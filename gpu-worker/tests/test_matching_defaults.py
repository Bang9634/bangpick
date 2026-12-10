import json
import os
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from bangpick_worker import __main__ as cli
from bangpick_worker import colmap_poses


class MatchingDefaultTests(unittest.TestCase):
    def test_colmap_default_and_explicit_matching_select_correct_command(self):
        for selected in (None, "sequential", "exhaustive"):
            expected = selected or "exhaustive"
            with self.subTest(matching=selected), TemporaryDirectory() as temporary:
                directory = Path(temporary)
                images = directory / "images"
                images.mkdir()
                for number in range(100):
                    (images / f"{number:05}.jpg").write_bytes(b"image")
                commands = []

                def fake_colmap(executable, command, *arguments, timeout_seconds):
                    commands.append(command)
                    if command == "mapper":
                        model = Path(arguments[arguments.index("--output_path") + 1]) / "0"
                        model.mkdir()
                        for name, count in (("cameras.bin", 1), ("images.bin", 100), ("points3D.bin", 1)):
                            (model / name).write_bytes(struct.pack("<Q", count))
                    return "--FeatureMatching.max_num_matches"

                options = {} if selected is None else {"matching": selected}
                with (
                    patch.object(colmap_poses.shutil, "which", return_value="colmap"),
                    patch.object(colmap_poses, "_run_colmap", side_effect=fake_colmap),
                ):
                    model = colmap_poses.estimate_camera_poses(images, directory / "colmap", **options)

                self.assertTrue(model.is_dir())
                self.assertEqual(commands, ["feature_extractor", f"{expected}_matcher", f"{expected}_matcher", "mapper"])
                summary = json.loads((directory / "colmap" / "summary.json").read_text())
                self.assertEqual(summary["matching"], expected)

    def test_claim_response_default_and_explicit_matching_reach_processor(self):
        for selected in (None, "sequential", "exhaustive"):
            expected = selected or "exhaustive"
            with self.subTest(matching=selected), TemporaryDirectory() as temporary:
                directory = Path(temporary)
                backend = Mock()
                claim = {"jobId": str(uuid4()), "leaseId": str(uuid4())}
                if selected is not None:
                    claim["matching"] = selected
                backend.claim_next.return_value = claim
                args = cli.argparse.Namespace(work_dir=directory, processor=["processor", "--matching", "{matching}"])
                with (
                    patch.object(cli, "download_assigned", return_value=(claim["leaseId"], directory / "source.mp4")),
                    patch.object(cli, "supervise_in_slot", return_value=0) as supervise,
                    patch.object(cli, "validate_ply"),
                    patch.object(cli, "upload_ply"),
                    patch.object(cli, "complete_result"),
                ):
                    result = cli.process_next(args, backend)
                self.assertEqual(result, cli.ProcessNextResult.COMPLETED)
                self.assertEqual(supervise.call_args.args[3], ["processor", "--matching", expected])

    def test_scene_builder_preserves_matching_and_stage_order(self):
        for selected in (None, "sequential", "exhaustive"):
            expected = selected or "exhaustive"
            with self.subTest(matching=selected), TemporaryDirectory() as temporary:
                directory = Path(temporary)
                video = directory / "source.mp4"
                output = directory / "room.ply"
                model = directory / "colmap" / "sparse" / "0"
                generated = directory / "generated.ply"
                calls = Mock()
                calls.extract.return_value = 100
                calls.estimate.return_value = model

                def write_ply(*arguments):
                    generated.write_bytes(b"ply")
                    generated.with_name("room.meta.json").write_text("{}", encoding="utf-8")
                    return generated

                calls.train.side_effect = write_ply
                options = {} if selected is None else {"matching": selected}
                with (
                    patch.object(cli, "extract_frames", calls.extract),
                    patch.object(cli, "estimate_camera_poses", calls.estimate),
                    patch.object(cli, "train_3dgs", calls.train),
                ):
                    result = cli.build_3d_scene(video, output, **options)
                self.assertEqual([entry[0] for entry in calls.mock_calls], ["extract", "estimate", "train"])
                calls.estimate.assert_called_once_with(directory / "images", directory / "colmap", matching=expected)
                calls.train.assert_called_once_with(directory / "images", model, directory / "3dgs")
                self.assertEqual(result, output)
                self.assertEqual(output.read_bytes(), b"ply")

    def test_build_cli_default_and_explicit_matching(self):
        for selected in (None, "sequential", "exhaustive"):
            expected = selected or "exhaustive"
            with self.subTest(matching=selected):
                arguments = ["bangpick-worker", "build-3d-scene"]
                if selected is not None:
                    arguments.extend(["--matching", selected])
                environment = {
                    "BANGPICK_INPUT_VIDEO": "input.mp4",
                    "BANGPICK_OUTPUT_PLY": "room.ply",
                    "BANGPICK_SPLAT_TRANSFORM_SCRIPT": "collision-cli.mjs",
                }
                with (
                    patch.object(sys, "argv", arguments),
                    patch.dict(os.environ, environment),
                    patch.object(cli, "resolve_collision_tools", return_value=(Path("collision-cli.mjs"), "node")),
                    patch.object(cli, "check_scene_metadata_environment"),
                    patch.object(cli, "generate_collision_mesh") as collision,
                    patch.object(cli, "build_3d_scene") as build,
                    patch.object(cli, "Transfers") as transfers,
                ):
                    cli.main()
                build.assert_called_once_with(Path("input.mp4"), Path("room.ply"), matching=expected)
                collision.assert_called_once_with(
                    Path("room.ply"), Path("collision"),
                    splat_transform_script=Path("collision-cli.mjs"), node_executable="node",
                )
                transfers.assert_not_called()

    def test_removed_retry_flag_is_rejected_by_queue_commands(self):
        for action in ("process-next", "work-loop"):
            with self.subTest(action=action):
                arguments = ["bangpick-worker", action, "--work-dir", "work", "--retryable", "--", "processor"]
                with patch.object(sys, "argv", arguments), patch.object(cli, "run") as run:
                    with self.assertRaises(SystemExit) as caught:
                        cli.main()
                self.assertEqual(caught.exception.code, 2)
                run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
