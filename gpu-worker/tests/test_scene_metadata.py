"""바닥 추정과 메타데이터 전송의 실패·재시도를 검증함."""
from argparse import Namespace
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np
from plyfile import PlyData, PlyElement

from bangpick_worker import __main__ as cli
from bangpick_worker.floor_plane import estimate_floor
from bangpick_worker import scene_metadata
from bangpick_worker.transfers import TransferError
import test_collision_pipeline as collision_tests
from test_process_next import process_args


class FloorPlaneTests(unittest.TestCase):
    def write_ply(self, root, *, sparse=False, opacity=4.0):
        rng = np.random.default_rng(3)
        count = 20 if sparse else 20000
        points = rng.uniform(-1, 1, (count, 3))
        points[:, 2] = -0.5 + 0.1 * points[:, 0] + rng.normal(0, 0.0005, count)
        vertices = np.empty(count, dtype=[(name, "f4") for name in ("x", "y", "z", "opacity")])
        for index, name in enumerate(("x", "y", "z")):
            vertices[name] = points[:, index]
        vertices["opacity"] = opacity
        path = root / "room.ply"
        PlyData([PlyElement.describe(vertices, "vertex")]).write(path)
        return path

    def test_tilted_plane_has_upward_unit_normal_and_signed_height(self):
        with TemporaryDirectory() as temporary:
            path = self.write_ply(Path(temporary))
            before = path.read_bytes()
            floor = estimate_floor(path, [0, 0, 1], [[0, 0, 0], [0.5, 0.5, 0]])
            self.assertIsNotNone(floor)
            normal = np.asarray(floor["normal"])
            expected = np.array([-0.1, 0, 1]) / np.sqrt(1.01)
            np.testing.assert_allclose(normal, expected, atol=0.003)
            self.assertAlmostEqual(floor["height"], -0.5 / np.sqrt(1.01), delta=0.003)
            self.assertGreaterEqual(floor["inlierRatio"], 0.15)
            self.assertEqual(floor["method"], "ransac_svd")
            self.assertEqual(path.read_bytes(), before)

    def test_sparse_or_transparent_points_fall_back_to_none(self):
        for options in ({"sparse": True}, {"opacity": -10.0}):
            with self.subTest(options=options), TemporaryDirectory() as temporary:
                path = self.write_ply(Path(temporary), **options)
                self.assertIsNone(estimate_floor(path, [0, 0, 1]))

    def test_plane_above_cameras_is_not_a_floor(self):
        with TemporaryDirectory() as temporary:
            path = self.write_ply(Path(temporary))
            self.assertIsNone(estimate_floor(path, [0, 0, 1], [[0, 0, -1]]))

    def test_missing_ply_and_invalid_settings_are_execution_errors(self):
        with self.assertRaises(ValueError):
            estimate_floor(Path("unused.ply"), [0, 0, 1], iterations=0)
        with TemporaryDirectory() as temporary:
            with self.assertRaises(OSError):
                estimate_floor(Path(temporary) / "missing.ply", [0, 0, 1])


class MetadataUploadTests(unittest.TestCase):
    setUp = collision_tests.CollisionPipelineTests.setUp
    record_upload = collision_tests.CollisionPipelineTests.record_upload
    pair_command = collision_tests.CollisionPipelineTests.pair_command
    actions = collision_tests.CollisionPipelineTests.actions

    def test_metadata_upload_failure_blocks_completion_and_manual_retry_sends_bundle(self):
        def upload(grant, path):
            if path.name == "room.meta.json":
                raise TransferError("metadata upload failed")
            self.record_upload(grant, path)
        self.backend.upload.side_effect = upload
        with self.assertRaises(TransferError):
            cli.process_next(process_args(self.root, self.pair_command()), self.backend)
        self.assertNotIn("result-complete", self.actions())
        self.assertNotIn("processing-failed", self.actions())
        ply = self.uploads[0][0]
        self.backend.upload.side_effect = self.record_upload
        cli.run(Namespace(action="upload", job_id=self.backend.job_id, work_dir=self.root, ply=ply), self.backend)
        self.assertEqual(self.actions()[-4:], ["result-upload", "collision-upload", "metadata-upload", "result-complete"])

    def test_missing_builtin_metadata_blocks_completion(self):
        command = self.pair_command()
        command[2] += "p.with_name('room.meta.json').unlink(); "
        with self.assertRaises(TransferError):
            cli.process_next(process_args(self.root, command), self.backend)
        self.assertNotIn("result-complete", self.actions())

    def test_metadata_size_bounds_checked_before_grant(self):
        for size in (0, 65536, 65537):
            with self.subTest(size=size):
                path = Mock(spec=Path)
                path.is_file.return_value = True
                path.stat.return_value.st_size = size
                backend = Mock()
                if size == 65536:
                    cli.upload_metadata("job", "lease", path, backend)
                    backend.command.assert_called_once_with("job", "metadata-upload", {"leaseId": "lease", "sizeBytes": size})
                else:
                    with self.assertRaises(TransferError):
                        cli.upload_metadata("job", "lease", path, backend)
                    backend.command.assert_not_called()


class SceneMetadataGenerationTests(unittest.TestCase):
    def generate(self, root, *, floor=None, floor_error=None):
        config_path = root / "config.yml"
        config_path.write_text("trusted generated config", encoding="utf-8")
        output = root / "room.meta.json"
        ply = root / "room.ply"
        poses = np.zeros((3, 3, 4))
        for index in range(3):
            poses[index, :, :3] = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]
            poses[index, :, 3] = [index, 0, 0]
        cameras = Mock()
        cameras.detach.return_value.cpu.return_value.numpy.return_value = poses
        parsed = SimpleNamespace(cameras=SimpleNamespace(camera_to_worlds=cameras),
                                 image_filenames=[Path(f"frame_{i}.jpg") for i in range(3)])
        parser_config = Mock(orientation_method="up")
        parser_config.setup.return_value.get_dataparser_outputs.return_value = parsed

        class TrainerConfig:
            pass
        config = TrainerConfig()
        config.pipeline = SimpleNamespace(datamanager=SimpleNamespace(data=root, dataparser=parser_config))
        yaml = ModuleType("yaml")
        yaml.Loader = object
        yaml.YAMLError = type("YAMLError", (Exception,), {})
        yaml.load = Mock(return_value=config)
        trainer = ModuleType("nerfstudio.engine.trainer")
        trainer.TrainerConfig = TrainerConfig
        with patch.dict(sys.modules, {"yaml": yaml, "nerfstudio.engine.trainer": trainer}), \
                patch.dict(os.environ, {scene_metadata.METADATA_PYTHON_ENV: ""}), \
                patch.object(scene_metadata, "estimate_floor", return_value=floor, side_effect=floor_error) as estimate:
            result = scene_metadata.generate_scene_metadata(config_path, output, ply_path=ply)
        estimate.assert_called_once()
        np.testing.assert_array_equal(estimate.call_args.kwargs["camera_positions"], poses[:, :, 3])
        self.assertEqual(result, output.resolve())
        return json.loads(output.read_text(encoding="utf-8"))

    def test_camera_coordinates_and_missing_floor_are_saved(self):
        with TemporaryDirectory() as temporary:
            result = self.generate(Path(temporary))
        self.assertEqual(result["schemaVersion"], 1)
        self.assertEqual(result["up"], [0, 0, 1])
        self.assertEqual(result["startCamera"]["position"], [1, 0, 0])
        self.assertEqual(result["startCamera"]["forward"], [0, 1, 0])
        self.assertEqual(result["startCamera"]["sourceImage"], "frame_1.jpg")
        self.assertIsNone(result["floor"])

    def test_floor_is_included_without_changing_up(self):
        floor = {"normal": [0, 0, 1], "height": -0.5, "inlierRatio": 0.7, "method": "ransac_svd"}
        with TemporaryDirectory() as temporary:
            result = self.generate(Path(temporary), floor=floor)
        self.assertEqual(result["floor"], floor)
        self.assertEqual(result["up"], [0, 0, 1])

    def test_floor_execution_error_is_not_silently_treated_as_no_floor(self):
        with TemporaryDirectory() as temporary:
            with self.assertRaises(scene_metadata.SceneMetadataError) as caught:
                self.generate(Path(temporary), floor_error=OSError("invalid ply"))
            self.assertEqual(caught.exception.code, "SCENE_METADATA_FAILED")
            self.assertFalse((Path(temporary) / "room.meta.json").exists())


if __name__ == "__main__":
    unittest.main()
