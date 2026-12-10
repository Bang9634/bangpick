from contextlib import redirect_stderr
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from bangpick_worker import __main__ as cli
from bangpick_worker import colmap_poses, preprocess, train_3dgs


class StageFailureTests(unittest.TestCase):
    def test_preprocess_errors_keep_code_and_remove_partial_frames(self):
        cases = [
            (FileNotFoundError(), "FFMPEG_NOT_FOUND"),
            (subprocess.TimeoutExpired("ffmpeg", 1800), "FRAME_EXTRACTION_TIMEOUT"),
            (subprocess.CalledProcessError(3, "ffmpeg", stderr=b"decode failed"), "FRAME_EXTRACTION_FAILED"),
        ]
        for error, code in cases:
            with self.subTest(code=code), TemporaryDirectory() as temporary:
                directory = Path(temporary)
                video = directory / "input.mp4"
                video.write_bytes(b"video")
                output = directory / "images"

                def fail(*args, **kwargs):
                    (Path(kwargs["cwd"]) / "frame_000001.jpg").write_bytes(b"partial")
                    raise error

                with (
                    patch.object(preprocess, '_check_ffmpeg_version'),
                    patch.object(preprocess, '_analyze_motion', return_value=[(0, 0.0, 0.0)]),
                    patch.object(preprocess.subprocess, 'run', side_effect=fail) as execute,
                ):
                    with self.assertRaises(preprocess.PreprocessError) as caught:
                        preprocess.extract_frames(video, output)
                self.assertEqual(caught.exception.code, code)
                self.assertGreater(execute.call_args.kwargs['timeout'], 0)
                self.assertLessEqual(execute.call_args.kwargs['timeout'], 1800)
                self.assertFalse(output.exists())
                self.assertEqual(list(directory.iterdir()), [video])

    def test_colmap_timeout_and_exit_error_codes_identify_stage(self):
        stages = {
            "feature_extractor": "COLMAP_FEATURE_EXTRACTION",
            "sequential_matcher": "COLMAP_MATCHING",
            "exhaustive_matcher": "COLMAP_MATCHING",
            "mapper": "COLMAP_MAPPING",
        }
        for command, prefix in stages.items():
            for error, suffix in [
                (subprocess.TimeoutExpired(command, 2), "TIMEOUT"),
                (subprocess.CalledProcessError(7, command, output="last log line"), "FAILED"),
            ]:
                with self.subTest(command=command, suffix=suffix):
                    with patch.object(colmap_poses.subprocess, "run", side_effect=error) as execute:
                        with self.assertRaises(colmap_poses.ColmapError) as caught:
                            colmap_poses._run_colmap("colmap", command, timeout_seconds=2)
                    self.assertEqual(caught.exception.code, f"{prefix}_{suffix}")
                    self.assertEqual(execute.call_args.kwargs["timeout"], 2)

    def test_nerfstudio_timeout_and_exit_codes_identify_stage(self):
        for stage, prefix in [("\uD559\uC2B5", "TRAINING"), ("PLY \uB0B4\uBCF4\uB0B4\uAE30", "EXPORT")]:
            for error, suffix in [
                (subprocess.TimeoutExpired("ns-command", 2), "TIMEOUT"),
                (subprocess.CalledProcessError(7, "ns-command"), "FAILED"),
            ]:
                with self.subTest(stage=prefix, suffix=suffix):
                    with patch.object(train_3dgs.subprocess, "run", side_effect=error) as execute:
                        with self.assertRaises(train_3dgs.TrainingError) as caught:
                            train_3dgs._run_nerfstudio(["ns-command"], stage, timeout_seconds=2)
                    self.assertEqual(caught.exception.code, f"{prefix}_{suffix}")
                    self.assertEqual(execute.call_args.kwargs["timeout"], 2)

    def test_invalid_timeouts_and_missing_executables_are_rejected(self):
        for function, arguments, code in [
            (colmap_poses._run_colmap, ("colmap", "mapper"), "INVALID_COLMAP_SETTINGS"),
            (train_3dgs._run_nerfstudio, (["ns-train"], "train"), "INVALID_NERFSTUDIO_SETTINGS"),
        ]:
            with self.subTest(code=code), patch("subprocess.run") as execute:
                with self.assertRaises((colmap_poses.ColmapError, train_3dgs.TrainingError)) as caught:
                    function(*arguments, timeout_seconds=0)
                self.assertEqual(caught.exception.code, code)
                execute.assert_not_called()
        for function, arguments, code in [
            (colmap_poses._run_colmap, ("colmap", "mapper"), "COLMAP_NOT_FOUND"),
            (train_3dgs._run_nerfstudio, (["ns-train"], "train"), "NERFSTUDIO_NOT_FOUND"),
        ]:
            with self.subTest(code=code), patch("subprocess.run", side_effect=FileNotFoundError):
                with self.assertRaises((colmap_poses.ColmapError, train_3dgs.TrainingError)) as caught:
                    function(*arguments, timeout_seconds=1)
                self.assertEqual(caught.exception.code, code)

    def test_stage_failure_stops_following_stages(self):
        for failed_stage in ("extract_frames", "estimate_camera_poses", "train_3dgs"):
            with self.subTest(stage=failed_stage), TemporaryDirectory() as temporary:
                directory = Path(temporary)
                error = {"extract_frames": preprocess.PreprocessError,
                         "estimate_camera_poses": colmap_poses.ColmapError,
                         "train_3dgs": train_3dgs.TrainingError}[failed_stage]("failed")
                with (
                    patch.object(cli, "extract_frames") as extract,
                    patch.object(cli, "estimate_camera_poses", return_value=directory / "model") as estimate,
                    patch.object(cli, "train_3dgs") as train,
                ):
                    steps = [extract, estimate, train]
                    index = ("extract_frames", "estimate_camera_poses", "train_3dgs").index(failed_stage)
                    steps[index].side_effect = error
                    with self.assertRaises(type(error)):
                        cli.build_3d_scene(directory / "input.mp4", directory / "room.ply")
                    for later in steps[index + 1:]:
                        later.assert_not_called()
                self.assertFalse((directory / "room.ply").exists())

    def test_child_failure_file_reaches_parent_report_without_upload(self):
        errors = [
            preprocess.PreprocessError("timeout", code="FRAME_EXTRACTION_TIMEOUT"),
            colmap_poses.ColmapError("timeout", code="COLMAP_MAPPING_TIMEOUT"),
            train_3dgs.TrainingError("timeout", code="TRAINING_TIMEOUT"),
            train_3dgs.TrainingError("timeout", code="EXPORT_TIMEOUT"),
            colmap_poses.InsufficientRegisteredImagesError(
                registered_images=2, total_images=495, matching="exhaustive"),
        ]
        for error in errors:
            with self.subTest(code=error.code), TemporaryDirectory() as temporary:
                directory = Path(temporary)
                job_id, lease = str(uuid4()), str(uuid4())
                backend = Mock()
                backend.command.return_value = {"status": "FAILED"}
                args = cli.argparse.Namespace(work_dir=directory, processor=["processor"])

                def child(*args, input_video, output_ply, **kwargs):
                    environment = {
                        "BANGPICK_INPUT_VIDEO": str(input_video),
                        "BANGPICK_OUTPUT_PLY": str(output_ply),
                        "BANGPICK_SPLAT_TRANSFORM_SCRIPT": "collision-cli.mjs",
                    }
                    with (
                        patch.object(sys, "argv", ["worker", "build-3d-scene"]),
                        patch.dict(os.environ, environment),
                        patch.object(cli, "resolve_collision_tools", return_value=(Path("collision-cli.mjs"), "node")),
                        patch.object(cli, "check_scene_metadata_environment"),
                        patch.object(cli, "build_3d_scene", side_effect=error),
                        redirect_stderr(StringIO()),
                    ):
                        with self.assertRaises(SystemExit) as caught:
                            cli.main()
                    failure = output_ply.parent / "failure.json"
                    self.assertTrue(failure.is_file())
                    self.assertFalse(failure.with_suffix(".json.tmp").exists())
                    return caught.exception.code

                with (
                    patch.object(cli, "download_next_job", return_value=(job_id, lease, directory / "source.mp4", "exhaustive")),
                    patch.object(cli, "supervise_in_slot", side_effect=child),
                    patch.object(cli, "upload_ply") as upload,
                    patch.object(cli, "complete_result") as complete,
                ):
                    with self.assertRaises(cli.ReportedJobFailure) as caught:
                        cli.process_next(args, backend)
                expected = {"leaseId": lease, "retryable": False, "code": error.code}
                if isinstance(error, colmap_poses.InsufficientRegisteredImagesError):
                    expected.update(matching="exhaustive", registeredImages=2, totalImages=495)
                backend.command.assert_called_once_with(job_id, "processing-failed", expected)
                self.assertEqual(caught.exception.status, "FAILED")
                upload.assert_not_called()
                complete.assert_not_called()

    def test_real_local_commands_are_stopped_by_timeout(self):
        for function, arguments, code in [
            (colmap_poses._run_colmap,
             (sys.executable, "-c", "import time; time.sleep(10)"), "COLMAP_COMMAND_TIMEOUT"),
            (train_3dgs._run_nerfstudio,
             ([sys.executable, "-c", "import time; time.sleep(10)"], "\uD559\uC2B5"), "TRAINING_TIMEOUT"),
        ]:
            with self.subTest(code=code):
                with self.assertRaises((colmap_poses.ColmapError, train_3dgs.TrainingError)) as caught:
                    function(*arguments, timeout_seconds=0.1)
                self.assertEqual(caught.exception.code, code)

    def test_training_and_export_timeouts_preserve_input_and_remove_staged_output(self):
        for failed_stage in ("training", "export"):
            with self.subTest(stage=failed_stage), TemporaryDirectory() as temporary:
                directory = Path(temporary)
                images = directory / "images"
                images.mkdir()
                (images / "frame.jpg").write_bytes(b"image")
                model = directory / "model"
                model.mkdir()
                for name in ("cameras.bin", "images.bin", "points3D.bin"):
                    (model / name).write_bytes(b"model")
                output = directory / "result"
                calls = []

                def fake_run(command, stage, *, timeout_seconds):
                    calls.append((stage, timeout_seconds))
                    if len(calls) == 1:
                        if failed_stage == "training":
                            raise train_3dgs.TrainingError("timeout", code="TRAINING_TIMEOUT")
                        runs = Path(command[command.index("--output-dir") + 1])
                        run = runs / "scene" / "splatfacto" / "train"
                        checkpoints = run / "nerfstudio_models"
                        checkpoints.mkdir(parents=True)
                        (run / "config.yml").write_text("config")
                        (checkpoints / "step-000000001.ckpt").write_bytes(b"checkpoint")
                    else:
                        raise train_3dgs.TrainingError("timeout", code="EXPORT_TIMEOUT")

                with (
                    patch.object(train_3dgs.shutil, "which", side_effect=lambda name: name),
                    patch.object(train_3dgs, "_run_nerfstudio", side_effect=fake_run),
                ):
                    with self.assertRaises(train_3dgs.TrainingError) as caught:
                        train_3dgs.train_3dgs(images, model, output)
                expected = "TRAINING_TIMEOUT" if failed_stage == "training" else "EXPORT_TIMEOUT"
                self.assertEqual(caught.exception.code, expected)
                self.assertEqual([value for _, value in calls], [3600] if failed_stage == "training" else [3600, 1800])
                self.assertFalse(output.exists())
                self.assertTrue((images / "frame.jpg").exists())
                self.assertEqual(set(directory.iterdir()), {images, model})

    def test_invalid_failure_files_do_not_pass_registration_details(self):
        values = ["not json", "[]", '{}', '{"code": 3}',
                  '{"code":"INSUFFICIENT_REGISTERED_IMAGES","matching":"exhaustive","registeredImages":true,"totalImages":495}',
                  '{"code":"INSUFFICIENT_REGISTERED_IMAGES","matching":"exhaustive","registeredImages":496,"totalImages":495}']
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "failure.json"
            self.assertIsNone(cli.read_processing_failure(path))
            for value in values:
                with self.subTest(value=value):
                    path.write_text(value, encoding="utf-8")
                    self.assertIsNone(cli.read_processing_failure(path))
            path.write_text(json.dumps({"code": "TRAINING_TIMEOUT", "matching": "unexpected", "secret": "ignored"}))
            self.assertEqual(cli.read_processing_failure(path), {"code": "TRAINING_TIMEOUT"})


if __name__ == "__main__":
    unittest.main()
