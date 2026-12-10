"""충돌 생성 결과의 큐 전달·업로드·수동 복구를 GPU 없이 검증함."""

from argparse import Namespace
from contextlib import redirect_stderr
from io import StringIO
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from bangpick_worker import __main__ as cli
from bangpick_worker.collision_mesh import CollisionMeshError
from bangpick_worker.transfers import CHUNK_SIZE, TransferError
from test_process_next import Backend, process_args, write_result_command


class CollisionPipelineTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.backend = Backend()
        self.uploads = []
        original_command = self.backend.command

        def command(job_id, action, payload):
            if action in {"collision-upload", "metadata-upload"}:
                self.backend.actions.append((action, payload))
                return {"sizeBytes": payload["sizeBytes"]}
            return original_command(job_id, action, payload)

        self.backend.command = Mock(side_effect=command)
        self.backend.upload = Mock(side_effect=self.record_upload)

    def record_upload(self, grant, path):
        self.assertEqual(grant["sizeBytes"], path.stat().st_size)
        self.uploads.append((path, path.read_bytes()))

    def pair_command(self, *, builtin=True, with_collision=True):
        # 파일 전달만 검증함. GLB 내부 구조는 test_collision_mesh에서 확인함.
        source = (
            "import os; from pathlib import Path; "
            "assert Path(os.environ['BANGPICK_INPUT_VIDEO']).read_bytes()==b'video'; "
            "p=Path(os.environ['BANGPICK_OUTPUT_PLY']); p.write_bytes(b'ply\\n'); "
        )
        if with_collision:
            source += (
                "g=p.parent/'collision'/'room.collision.glb'; "
                "g.parent.mkdir(); g.write_bytes(b'collision fixture'); "
            )
        if builtin:
            source += "p.with_name('room.meta.json').write_text('{}', encoding='utf-8'); "
        return [sys.executable, "-c", source, "build-3d-scene" if builtin else "external"]

    def actions(self):
        return [action for action, _ in self.backend.actions]

    def test_queue_uploads_ply_then_collision_then_completes(self):
        result = cli.process_next(process_args(self.root, self.pair_command()), self.backend)
        self.assertEqual(result, cli.ProcessNextResult.COMPLETED)
        self.assertEqual(self.actions(), ["claim", "heartbeat", "result-upload", "collision-upload", "metadata-upload", "result-complete"])
        self.assertEqual([path.name for path, _ in self.uploads], ["room.ply", "room.collision.glb", "room.meta.json"])

    def test_external_processor_keeps_ply_only_compatibility(self):
        cli.process_next(process_args(self.root, write_result_command()), self.backend)
        self.assertEqual(self.actions(), ["claim", "heartbeat", "result-upload", "result-complete"])

    def test_external_processor_can_upload_optional_collision(self):
        cli.process_next(process_args(self.root, self.pair_command(builtin=False)), self.backend)
        self.assertEqual(self.actions()[-3:], ["result-upload", "collision-upload", "result-complete"])

    def test_missing_required_collision_never_completes(self):
        with self.assertRaises(TransferError):
            cli.process_next(process_args(self.root, self.pair_command(with_collision=False)), self.backend)
        self.assertNotIn("result-complete", self.actions())
        self.assertNotIn("processing-failed", self.actions())

    def test_ply_upload_failure_stops_before_collision_and_completion(self):
        self.backend.upload.side_effect = TransferError("upload failed")
        with self.assertRaises(TransferError):
            cli.process_next(process_args(self.root, self.pair_command()), self.backend)
        self.assertEqual(self.actions(), ["claim", "heartbeat", "result-upload"])

    def test_collision_failure_retries_both_files_without_reprocessing(self):
        def fail_collision(grant, path):
            if path.suffix == ".glb":
                raise TransferError("collision upload failed")
            self.record_upload(grant, path)

        self.backend.upload.side_effect = fail_collision
        with self.assertRaises(TransferError):
            cli.process_next(process_args(self.root, self.pair_command()), self.backend)
        self.assertNotIn("result-complete", self.actions())
        self.assertNotIn("processing-failed", self.actions())
        ply = self.uploads[0][0]
        collision = ply.parent / "collision" / "room.collision.glb"
        self.assertTrue(ply.is_file())
        self.assertTrue(collision.is_file())
        self.backend.upload.side_effect = self.record_upload
        with patch.object(cli, "supervise_in_slot") as process:
            cli.run(Namespace(action="upload", job_id=self.backend.job_id, work_dir=self.root,
                              ply=ply, collision=collision), self.backend)
        process.assert_not_called()
        self.assertEqual(self.backend.claim_next_calls, 1)
        self.assertEqual(self.actions(), ["claim", "heartbeat", "result-upload", "collision-upload",
                                         "result-upload", "collision-upload", "metadata-upload", "result-complete"])

    def test_completion_retry_does_not_upload_files_again(self):
        self.backend.fail_completion = True
        with self.assertRaises(TransferError):
            cli.process_next(process_args(self.root, self.pair_command()), self.backend)
        before = list(self.uploads)
        self.backend.fail_completion = False
        cli.run(Namespace(action="complete", job_id=self.backend.job_id, work_dir=self.root), self.backend)
        self.assertEqual(self.uploads, before)
        self.assertEqual(self.actions()[-2:], ["result-complete", "result-complete"])

    def prepare_manual_upload(self, collision=True):
        directory = self.root / self.backend.job_id
        directory.mkdir()
        (directory / "lease").write_text(self.backend.lease, encoding="ascii")
        ply = directory / "room.ply"
        ply.write_bytes(b"ply\n")
        if collision:
            path = directory / "collision" / "room.collision.glb"
            path.parent.mkdir()
            path.write_bytes(b"collision fixture")
        return ply

    def test_manual_upload_discovers_default_collision_path(self):
        ply = self.prepare_manual_upload()
        cli.run(Namespace(action="upload", job_id=self.backend.job_id, work_dir=self.root, ply=ply), self.backend)
        self.assertEqual(self.actions(), ["result-upload", "collision-upload", "result-complete"])

    def test_manual_ply_only_upload_remains_supported(self):
        ply = self.prepare_manual_upload(collision=False)
        cli.run(Namespace(action="upload", job_id=self.backend.job_id, work_dir=self.root, ply=ply), self.backend)
        self.assertEqual(self.actions(), ["result-upload", "result-complete"])

    def test_missing_explicit_collision_is_not_silently_skipped(self):
        ply = self.prepare_manual_upload(collision=False)
        with self.assertRaises(TransferError):
            cli.run(Namespace(action="upload", job_id=self.backend.job_id, work_dir=self.root,
                              ply=ply, collision=ply.parent / "missing.glb"), self.backend)
        self.assertNotIn("result-complete", self.actions())

    def test_upload_size_boundary_is_checked_before_glb_grant(self):
        for size in (0, 64 * CHUNK_SIZE, 64 * CHUNK_SIZE + 1):
            with self.subTest(size=size):
                path = Mock(spec=Path)
                path.is_file.return_value = True
                path.stat.return_value.st_size = size
                backend = Mock()
                if size == 64 * CHUNK_SIZE:
                    cli.upload_collision("job", "lease", path, backend)
                    backend.command.assert_called_once_with(
                        "job", "collision-upload", {"leaseId": "lease", "sizeBytes": size})
                    backend.upload.assert_called_once()
                else:
                    with self.assertRaises(TransferError):
                        cli.upload_collision("job", "lease", path, backend)
                    backend.command.assert_not_called()

    def test_upload_cli_parses_collision_argument(self):
        argv = ["worker", "upload", self.backend.job_id, "--work-dir", str(self.root),
                "room.ply", "--collision", "custom.glb"]
        with patch.object(sys, "argv", argv), patch.object(cli, "Transfers"), patch.object(cli, "run") as run:
            cli.main()
        self.assertEqual(run.call_args.args[0].collision, Path("custom.glb"))


class CollisionCommandTests(unittest.TestCase):
    def test_normal_and_experiment_paths_share_collision_step(self):
        for experiment_mode in (False, True):
            with self.subTest(experiment_mode=experiment_mode), TemporaryDirectory() as temporary:
                root = Path(temporary)
                output = root / "room.ply"
                script = root / "cli.mjs"
                events = []
                environment = {"BANGPICK_INPUT_VIDEO": str(root / "source.mp4"),
                               "BANGPICK_OUTPUT_PLY": str(output),
                               "BANGPICK_SPLAT_TRANSFORM_SCRIPT": str(script)}
                argv = ["worker", "build-3d-scene"]
                if experiment_mode:
                    argv.extend(["--experiment-config", "unused.json"])

                def resolve_tools(path):
                    self.assertEqual(path, script)
                    events.append("tools")
                    return script, "node"

                def build(*args, **kwargs):
                    events.append("ply")
                    output.write_bytes(b"ply\n")

                def generate(ply, directory, **options):
                    self.assertTrue(ply.is_file())
                    self.assertEqual(directory, root / "collision")
                    self.assertEqual(options, {"splat_transform_script": script, "node_executable": "node"})
                    events.append("collision")

                with (
                    patch.dict(os.environ, environment, clear=True),
                    patch.object(sys, "argv", argv),
                    patch.object(cli.ExperimentSettings, "load", return_value=Mock()),
                    patch.object(cli, "resolve_collision_tools", side_effect=resolve_tools),
                    patch.object(cli, "check_scene_metadata_environment"),
                    patch.object(cli, "build_3d_scene", side_effect=build) as normal,
                    patch.object(cli, "_run_experiment_scene", side_effect=build) as experiment,
                    patch.object(cli, "generate_collision_mesh", side_effect=generate),
                    patch.object(cli, "Transfers") as transfers,
                ):
                    cli.main()
                self.assertEqual(events, ["tools", "ply", "collision"])
                self.assertEqual(normal.call_count, int(not experiment_mode))
                self.assertEqual(experiment.call_count, int(experiment_mode))
                transfers.assert_not_called()

    def test_collision_error_file_reaches_backend_without_upload(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            backend = Backend()

            def child(*args, input_video, output_ply, **kwargs):
                environment = {"BANGPICK_INPUT_VIDEO": str(input_video),
                               "BANGPICK_OUTPUT_PLY": str(output_ply),
                               "BANGPICK_SPLAT_TRANSFORM_SCRIPT": "cli.mjs"}
                output_ply.parent.mkdir(parents=True, exist_ok=True)
                error = CollisionMeshError("timeout", code="COLLISION_MESH_TIMEOUT")
                with (
                    patch.dict(os.environ, environment, clear=True),
                    patch.object(sys, "argv", ["worker", "build-3d-scene"]),
                    patch.object(cli, "resolve_collision_tools", return_value=(Path("cli.mjs"), "node")),
                    patch.object(cli, "check_scene_metadata_environment"),
                    patch.object(cli, "build_3d_scene", side_effect=lambda *a, **kw: output_ply.write_bytes(b"ply\n")),
                    patch.object(cli, "generate_collision_mesh", side_effect=error),
                    redirect_stderr(StringIO()),
                    self.assertRaises(SystemExit) as caught,
                ):
                    cli.main()
                self.assertEqual(json.loads((output_ply.parent / "failure.json").read_text()),
                                 {"code": "COLLISION_MESH_TIMEOUT"})
                self.assertFalse((output_ply.parent / "failure.json.tmp").exists())
                return caught.exception.code

            with patch.object(cli, "supervise_in_slot", side_effect=child):
                with self.assertRaises(cli.ReportedJobFailure):
                    cli.process_next(process_args(root, ["worker", "build-3d-scene"]), backend)
            self.assertEqual(backend.actions[-1], (
                "processing-failed", {"leaseId": backend.lease, "retryable": False, "code": "COLLISION_MESH_TIMEOUT"}))
            self.assertIsNone(backend.uploaded)

    def test_missing_tool_configuration_stops_before_training(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            environment = {"BANGPICK_INPUT_VIDEO": "input.mp4", "BANGPICK_OUTPUT_PLY": str(root / "room.ply")}
            with (
                patch.dict(os.environ, environment, clear=True),
                patch.object(sys, "argv", ["worker", "build-3d-scene"]),
                patch.object(cli, "build_3d_scene") as build,
                patch.object(cli, "generate_collision_mesh") as generate,
                redirect_stderr(StringIO()),
                self.assertRaises(SystemExit) as caught,
            ):
                cli.main()
            self.assertEqual(caught.exception.code, 1)
            self.assertEqual(json.loads((root / "failure.json").read_text())["code"], "SPLAT_TRANSFORM_NOT_FOUND")
            build.assert_not_called()
            generate.assert_not_called()


if __name__ == "__main__":
    unittest.main()
