import argparse
from contextlib import nullcontext
import errno
import json
import os
from pathlib import Path
import signal
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from bangpick_worker import __main__ as cli
from bangpick_worker import experiment_evidence, profiling
from bangpick_worker.colmap_poses import ColmapError, InsufficientRegisteredImagesError, estimate_camera_poses
from bangpick_worker.experiment import ATTEMPT_ENV, CONFIG_ENV, SETTINGS_ENV, Experiment, link_or_copy
from bangpick_worker.experiment_config import ExperimentConfigError, ExperimentSettings, resolve_matching
from bangpick_worker.preprocess import PreprocessError, extract_fixed_frames
from bangpick_worker.train_3dgs import TrainingError, _run_nerfstudio, train_3dgs


def image_records(names):
    return struct.pack("<Q", len(names)) + b"".join(
        bytes(64) + name.encode() + b"\0" + struct.pack("<Q", 0) for name in names
    )


class ExperimentTests(unittest.TestCase):
    def test_config_validation_and_matching_sources(self):
        for override in ({"fps": True}, {"jpeg_quality": 32}, {"camera_optimizer": "invalid"},
                         {"sift_peak_threshold": float("nan")}, {"profile": 1}, {"unrecognized": "x"}):
            with self.subTest(override=override), self.assertRaises(ExperimentConfigError):
                ExperimentSettings.parse({"root": "runs", **override})
        for backend_present, backend, explicit, configured, expected, source in (
            (True, "sequential", "exhaustive", "exhaustive", "sequential", "backend"),
            (False, None, "exhaustive", "sequential", "exhaustive", "cli"),
            (False, None, None, "sequential", "sequential", "experiment"),
            (False, None, None, None, "exhaustive", "default"),
        ):
            result = resolve_matching(backend_present, backend, explicit, configured)
            self.assertEqual((result["effective"], result["source"]), (expected, source))
            self.assertEqual(result["backend_present"], backend_present)
        with self.assertRaises(ExperimentConfigError):
            resolve_matching(True, None, "exhaustive", "sequential")

    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.settings = ExperimentSettings(root=str(self.root / "evidence"), profile=False)

    def start(self, *, standalone=True):
        return Experiment.start(self.settings, None, resolve_matching(False, None, None, None),
                                queued=not standalone)

    def test_attempts_keep_original_bytes_after_download_replacement(self):
        job = str(uuid4())
        original = self.root / "source.mp4"
        original.write_bytes(b"first")
        first = Experiment.start(self.settings, job, {}, queued=True)
        first_source = first.snapshot_input(original)
        replacement = original.with_suffix(".tmp")
        replacement.write_bytes(b"second")
        replacement.replace(original)
        second = Experiment.start(self.settings, job, {}, queued=True)
        second_source = second.snapshot_input(original)
        self.assertNotEqual(first.directory, second.directory)
        self.assertEqual(first_source.read_bytes(), b"first")
        self.assertEqual(second_source.read_bytes(), b"second")

    def test_cross_volume_copy_does_not_overwrite_an_existing_artifact(self):
        source = self.root / "source"
        target = self.root / "target"
        source.write_bytes(b"new")
        target.write_bytes(b"existing")
        with patch("bangpick_worker.experiment.os.link", side_effect=OSError(errno.EXDEV, "cross-device link")):
            with self.assertRaises(FileExistsError):
                link_or_copy(source, target)
            self.assertEqual(target.read_bytes(), b"existing")
            target.unlink()
            link_or_copy(source, target)
            self.assertEqual(target.read_bytes(), b"new")
        self.assertEqual(set(self.root.iterdir()), {source, target})

    def test_invalid_config_exits_before_connecting_to_backend(self):
        config = self.root / "config.json"
        config.write_text(json.dumps({"root": "runs", "fps": 0}))
        with (
            patch.dict(os.environ, {CONFIG_ENV: str(config)}),
            patch.object(sys, "argv", ["worker", "process-next", "--work-dir", str(self.root), "--",
                                       "worker", "build-3d-scene"]),
            patch.object(cli, "Transfers") as transfers,
            self.assertRaises(SystemExit) as exit_error,
        ):
            cli.main()
        self.assertEqual(exit_error.exception.code, 2)
        transfers.assert_not_called()

    def test_service_matching_and_artifact_failure_are_isolated(self):
        job, lease = str(uuid4()), str(uuid4())
        backend = Mock()
        backend.claim_next.return_value = {"jobId": job, "leaseId": lease, "matching": "sequential"}
        backend.command.side_effect = lambda _job, action, _payload: {
            "claim": {"leaseId": lease, "extension": ".mp4", "transfer": {"url": "https://private/token"}},
            "result-upload": {"url": "https://private/another-token"},
            "collision-upload": {"url": "https://private/collision-token"},
            "metadata-upload": {"url": "https://private/metadata-token"},
            "result-complete": {"status": "RESULT_READY"},
        }[action]
        backend.download.side_effect = lambda _grant, path: path.write_bytes(b"source")
        args = argparse.Namespace(work_dir=self.root / "work",
                                  processor=["bangpick-worker", "build-3d-scene", "--matching=exhaustive"],
                                  experiment_settings=self.settings)

        def process(_job, _lease, _work, command, _backend, *, input_video, output_ply, experiment,
                    child_environment):
            self.assertEqual(command[-2:], ["--matching", "sequential"])
            self.assertEqual(child_environment[ATTEMPT_ENV], str(experiment.directory))
            self.assertIn(SETTINGS_ENV, child_environment)
            self.assertEqual(input_video.read_bytes(), b"source")
            output_ply.parent.mkdir(parents=True)
            output_ply.write_bytes(b"ply\n")
            output_ply.with_name("room.meta.json").write_text("{}", encoding="utf-8")
            collision = output_ply.parent / "collision" / "room.collision.glb"
            collision.parent.mkdir()
            collision.write_bytes(b"collision fixture; GLB generation is tested separately")
            with experiment.stage("reconstruction"):
                experiment.event("artifact_storage", "incomplete", reason="input_snapshot_failed")
            return 0

        with patch.object(cli, "supervise_in_slot", side_effect=process):
            self.assertEqual(cli.process_next(args, backend), cli.ProcessNextResult.COMPLETED)
        directory, = (self.root / "evidence" / job).iterdir()
        manifest = json.loads((directory / "manifest.json").read_text())
        self.assertEqual(manifest["service_status"], "RESULT_READY")
        self.assertEqual(manifest["reconstruction_status"], "succeeded")
        self.assertEqual(manifest["evidence_status"], "incomplete")
        self.assertEqual(manifest["matching"]["source"], "backend")
        self.assertEqual(manifest["matching"]["cli"], "exhaustive")
        for file in [directory / "manifest.json", directory / "logs/worker.jsonl"]:
            recorded = file.read_text(encoding="utf-8")
            self.assertNotIn(lease, recorded)
            self.assertNotIn("https://private/", recorded)
        self.assertEqual(
            [call.args[1].name for call in backend.upload.call_args_list],
            ["room.ply", "room.collision.glb", "room.meta.json"],
        )

    def test_unselected_job_uses_service_defaults(self):
        job, lease = str(uuid4()), str(uuid4())
        settings = ExperimentSettings(str(self.root / "evidence"), job_id=str(uuid4()), matching="sequential")
        backend = Mock()
        backend.claim_next.return_value = {"jobId": job, "leaseId": lease}
        args = argparse.Namespace(work_dir=self.root / "work", processor=["worker", "--matching", "{matching}"],
                                  experiment_settings=settings)
        with (
            patch.object(cli, "download_assigned", return_value=(lease, self.root / "source.mp4")),
            patch.object(cli, "supervise_in_slot", return_value=0) as supervise,
            patch.object(cli, "validate_ply"), patch.object(cli, "upload_ply"), patch.object(cli, "complete_result"),
        ):
            cli.process_next(args, backend)
        self.assertEqual(supervise.call_args.args[3][-1], "exhaustive")
        self.assertNotIn("child_environment", supervise.call_args.kwargs)
        self.assertFalse(Path(settings.root).exists())

    def test_failed_extraction_keeps_partial_frames_and_timing(self):
        attempt = self.start()
        video = self.root / "source.mp4"
        video.write_bytes(b"video")
        images = attempt.directory / "images"

        def fail(_name, command, *, cwd, timeout):
            self.assertEqual(command[command.index("-q:v") + 1], "2")
            (cwd / "frame_000001.jpg").write_bytes(b"partial")
            raise subprocess.TimeoutExpired(command, timeout)

        with patch.object(attempt, "command", side_effect=fail), self.assertRaises(PreprocessError) as failure:
            extract_fixed_frames(video, images, experiment=attempt, preserve=True)
        self.assertEqual(failure.exception.code, "FRAME_EXTRACTION_TIMEOUT")
        self.assertTrue((images / "frame_000001.jpg").is_file())

    def test_b00_scene_uses_fixed_extraction(self):
        source = self.root / "source.mp4"
        output = self.root / "export" / "room.ply"
        with (
            patch.object(cli, "extract_frames") as dynamic,
            patch.object(cli, "extract_fixed_frames", side_effect=PreprocessError("stop at extraction")) as fixed,
            self.assertRaises(PreprocessError),
        ):
            cli.build_experiment_scene(source, output, "exhaustive", self.settings, None)
        dynamic.assert_not_called()
        fixed.assert_called_once_with(source, output.parent / "images", fps=6, jpeg_quality=2,
                                      experiment=None, preserve=False)

    def test_timed_out_command_keeps_log_and_stops(self):
        attempt = self.start()
        arguments = [sys.executable, "-u", "-c", "import time; print('before timeout'); time.sleep(20)"]
        with self.assertRaises(subprocess.TimeoutExpired):
            attempt.command("test_stage", arguments, timeout=1.5)
        self.assertIn("before timeout", (attempt.directory / "logs/test_stage.log").read_text())
        self.assertEqual(list(attempt.records())[-1]["status"], "timed_out")

    @unittest.skipUnless(os.name == "posix", "requires POSIX process groups and SIGTERM")
    def test_sigterm_preserves_log_and_reaps_running_command(self):
        code = """
import sys
from bangpick_worker.__main__ import TerminationRequested, interrupt_on_sigterm
from bangpick_worker.experiment import Experiment
from bangpick_worker.experiment_config import ExperimentSettings
settings = ExperimentSettings(sys.argv[1])
attempt = Experiment.start(settings, None, {}, queued=False)
try:
    with interrupt_on_sigterm(), attempt.stage("reconstruction"):
        attempt.command("active", [sys.executable, "-u", "-c",
                                   "import os,time; print(os.getpid()); time.sleep(30)"], timeout=25)
except TerminationRequested:
    sys.exit(143)
finally:
    attempt.finish()
"""
        with subprocess.Popen([sys.executable, "-c", code, self.settings.root],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as command:
            try:
                until = time.monotonic() + 8
                files = []
                while command.poll() is None and time.monotonic() < until:
                    files = [path for path in Path(self.settings.root).glob("standalone/*/logs/active.log")
                             if path.stat().st_size]
                    if files:
                        break
                    time.sleep(0.05)
                self.assertEqual(len(files), 1)
                child_pid = int(files[0].read_text().strip())
                command.send_signal(signal.SIGTERM)
                self.assertEqual(command.wait(timeout=8), 143)
                with self.assertRaises(ProcessLookupError):
                    os.kill(child_pid, 0)
                manifest = json.loads((files[0].parents[1] / "manifest.json").read_text())
                self.assertEqual(manifest["reconstruction_status"], "interrupted")
                self.assertEqual(manifest["evidence_status"], "incomplete")
            finally:
                if command.poll() is None:
                    command.terminate()
                    try:
                        command.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        command.kill()

    def test_unavailable_log_still_drains_the_tool_output(self):
        attempt = self.start()
        message = "no storage for this observation"
        with patch.object(attempt, "log", return_value=nullcontext()):
            result = attempt.command("test_stage", [sys.executable, "-c", f"print({message!r})"], timeout=4)
        self.assertIn(message.encode(), result.stdout)

    def test_retains_colmap_models_and_registration_on_failed_gate(self):
        attempt = self.start()
        images = attempt.directory / "images"
        images.mkdir()
        for index in range(1, 9):
            (images / f"frame_{index:06d}.jpg").touch()

        def command(stage, arguments, *, timeout):
            if stage == "colmap_mapping":
                for index, names in enumerate((
                    ["frame_000001.jpg", "frame_000007.jpg"],
                    ["frame_000001.jpg", "frame_000002.jpg", "frame_000008.jpg"],
                )):
                    model = Path(arguments[arguments.index("--output_path") + 1]) / str(index)
                    model.mkdir()
                    (model / "images.bin").write_bytes(image_records(names))
                    for name in ("cameras.bin", "points3D.bin"):
                        (model / name).write_bytes(struct.pack("<Q", 1))
            return subprocess.CompletedProcess(arguments, 0, stdout=b"--SiftMatching.max_num_matches")

        with (
            patch.object(attempt, "command", side_effect=command),
            patch("bangpick_worker.colmap_poses.shutil.which", return_value="colmap"),
            self.assertRaises(InsufficientRegisteredImagesError),
        ):
            estimate_camera_poses(images, attempt.directory / "colmap", settings=self.settings,
                                  experiment=attempt, preserve=True)
        coverage = json.loads((attempt.directory / "registration-coverage.json").read_text())
        self.assertEqual(coverage["longest_gap"]["frames"], 5)
        self.assertAlmostEqual(coverage["longest_gap"]["duration_seconds"], 5 / 6)
        self.assertTrue((attempt.directory / "colmap/sparse/0/images.bin").is_file())
        self.assertTrue((attempt.directory / "colmap/sparse/1/images.bin").is_file())

    def test_mapper_failure_preserves_partial_model_and_failure_code(self):
        attempt = self.start()
        images = attempt.directory / "images"
        images.mkdir()
        for index in (1, 2):
            (images / f"frame_{index:06d}.jpg").touch()

        def command(stage, arguments, *, timeout):
            if stage == "colmap_mapping":
                model = Path(arguments[arguments.index("--output_path") + 1]) / "0"
                model.mkdir()
                (model / "images.bin").write_bytes(b"unfinished")
                raise subprocess.CalledProcessError(1, arguments)
            return subprocess.CompletedProcess(arguments, 0, stdout=b"--SiftMatching.max_num_matches")

        with (
            patch.object(attempt, "command", side_effect=command),
            patch("bangpick_worker.colmap_poses.shutil.which", return_value="colmap"),
            self.assertRaises(ColmapError) as failure,
        ):
            estimate_camera_poses(images, attempt.directory / "colmap", settings=self.settings,
                                  experiment=attempt, preserve=True)
        self.assertEqual(failure.exception.code, "COLMAP_MAPPING_FAILED")
        summary = json.loads((attempt.directory / "colmap/summary.json").read_text())
        self.assertEqual(summary["mapping_status"], "failed")
        self.assertEqual(summary["incomplete_models"], ["0"])
        self.assertEqual((attempt.directory / "colmap/sparse/0/images.bin").read_bytes(), b"unfinished")

    def test_training_passes_checkpoint_options_and_preserves_config(self):
        attempt = self.start()
        images, model = (attempt.directory / name for name in ("images", "model"))
        for directory in (images, model):
            directory.mkdir()
        (images / "frame_000001.jpg").touch()
        for filename in ("cameras.bin", "images.bin", "points3D.bin"):
            (model / filename).touch()

        def run(stage, command, *, timeout):
            def value(flag):
                return command[command.index(flag) + 1]

            if stage == "training":
                self.assertEqual(value("--max-num-iterations"), "20000")
                self.assertEqual(value("--downscale-factor"), "1")
                self.assertEqual(value("--steps-per-save"), "5000")
                self.assertEqual(value("--save-only-latest-checkpoint"), "False")
                self.assertNotIn("--pipeline.model.camera-optimizer.mode", command)
                run_dir = attempt.directory / experiment_evidence.TRAIN_RUN
                (run_dir / "nerfstudio_models").mkdir(parents=True)
                (run_dir / "nerfstudio_models/step-000019999.ckpt").touch()
                (run_dir / "config.yml").touch()
            elif stage == "export":
                output = Path(value("--output-dir"))
                output.mkdir()
                (output / "room.ply").touch()
            return subprocess.CompletedProcess(command, 0, stdout=b"--steps-per-save --save-only-latest-checkpoint")

        with (
            patch.object(attempt, "command", side_effect=run),
            patch("bangpick_worker.train_3dgs.shutil.which", side_effect=lambda name: name),
            patch("bangpick_worker.train_3dgs._validate_gaussian_ply"),
            patch("bangpick_worker.train_3dgs.generate_scene_metadata") as metadata,
        ):
            output = train_3dgs(images, model, attempt.directory / "export", settings=self.settings,
                                experiment=attempt, preserve=True)
        self.assertTrue(output.is_file())
        metadata.assert_called_once_with(
            attempt.directory / experiment_evidence.TRAIN_RUN / "config.yml",
            output.with_name("room.meta.json"), ply_path=output,
        )
        self.assertTrue((attempt.directory / experiment_evidence.TRAIN_RUN / "config.yml").is_file())

    def test_training_option_probe_timeout_uses_existing_failure_code(self):
        attempt = self.start()
        arguments = ["ns-train", "splatfacto", "--help"]
        with (
            patch.object(attempt, "command", side_effect=subprocess.TimeoutExpired(arguments, 1)),
            self.assertRaises(TrainingError) as failure,
        ):
            _run_nerfstudio(arguments, "CLI 도움말", timeout_seconds=1, experiment=attempt)
        self.assertEqual(failure.exception.code, "NERFSTUDIO_TIMEOUT")

    def test_sampling_process_is_reaped_after_interruption(self):
        settings = ExperimentSettings(str(self.root / "profiling"))
        attempt = Experiment.start(settings, None, {}, queued=False)
        popen = subprocess.Popen
        children = []

        def start(_command, **options):
            child = popen([sys.executable, "-c", "import time; time.sleep(20)"], **options)
            children.append(child)
            return child

        with patch.object(profiling.subprocess, "Popen", side_effect=start), self.assertRaises(KeyboardInterrupt):
            with profiling.profile(attempt):
                raise KeyboardInterrupt
        self.assertIsNotNone(children[0].poll())
        self.assertTrue(any(event["stage"] == "gpu_sampling" and event["status"] == "stopped"
                            for event in attempt.records()))

    def test_collection_reports_missing_evidence_and_detects_changed_bytes(self):
        attempt = self.start()
        source_dir = attempt.directory / "input"
        source_dir.mkdir()
        source = source_dir / "source.mp4"
        source.write_bytes(b"video bytes")
        attempt.finish()
        manifest = experiment_evidence.collect(attempt.directory, "0" * 64)
        self.assertEqual(manifest["evidence_status"], "incomplete")
        self.assertIn("input_sha256_match", manifest["evidence_missing"])
        self.assertIn("input/source.mp4", manifest["artifacts"])
        self.assertEqual(experiment_evidence.verify(attempt.directory), "incomplete")
        source.write_bytes(b"other bytes")
        with self.assertRaises(ValueError):
            experiment_evidence.verify(attempt.directory)
