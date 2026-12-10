import base64
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from bangpick_worker import collision_mesh as collision


def minimal_glb(*, index_count=3):
    """구조 검사에 사용할 삼각형 하나짜리 GLB를 만듦."""
    binary = struct.pack("<9f3H", 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 2)
    document = {
        "asset": {"version": "2.0"},
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": 36},
            {"buffer": 0, "byteOffset": 36, "byteLength": 6},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"},
            {"bufferView": 1, "componentType": 5123, "count": index_count, "type": "SCALAR"},
        ],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
    }
    encoded = json.dumps(document).encode()
    encoded += b" " * (-len(encoded) % 4)
    padded_binary = binary + b"\0" * (-len(binary) % 4)
    total = 12 + 8 + len(encoded) + 8 + len(padded_binary)
    return (
        struct.pack("<4sII", b"glTF", 2, total)
        + struct.pack("<II", len(encoded), 0x4E4F534A) + encoded
        + struct.pack("<II", len(padded_binary), 0x004E4942) + padded_binary
    )


class CollisionValidationTests(unittest.TestCase):
    def test_accepts_a_triangle_and_rejects_missing_or_damaged_results(self):
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "room.collision.glb"
            with self.assertRaises(collision.CollisionMeshError) as missing:
                collision._validate_collision_glb(path)
            self.assertEqual(missing.exception.code, "COLLISION_GLB_NOT_FOUND")
            path.write_bytes(minimal_glb())
            collision._validate_collision_glb(path)
            for invalid in (b"not glb", minimal_glb()[:-1], minimal_glb(index_count=2)):
                with self.subTest(size=len(invalid)):
                    path.write_bytes(invalid)
                    with self.assertRaises(collision.CollisionMeshError) as damaged:
                        collision._validate_collision_glb(path)
                    self.assertEqual(damaged.exception.code, "INVALID_COLLISION_GLB")

    def test_resolves_tools_and_distinguishes_missing_script_from_missing_node(self):
        with TemporaryDirectory() as temporary:
            script = Path(temporary) / "collision cli.mjs"
            with patch.object(collision.shutil, "which", return_value=sys.executable):
                with self.assertRaises(collision.CollisionMeshError) as missing:
                    collision.resolve_collision_tools(script)
                self.assertEqual(missing.exception.code, "SPLAT_TRANSFORM_NOT_FOUND")
                script.write_text("// test fixture", encoding="utf-8")
                self.assertEqual(
                    collision.resolve_collision_tools(script),
                    (script.resolve(), sys.executable),
                )
            with patch.object(collision.shutil, "which", return_value=None):
                with self.assertRaises(collision.CollisionMeshError) as missing:
                    collision.resolve_collision_tools(script)
                self.assertEqual(missing.exception.code, "NODE_NOT_FOUND")


class CollisionGenerationTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.ply = self.root / "source room.ply"
        self.ply.write_bytes(b"ply\nend_header\n")
        self.script = self.root / "collision cli.mjs"
        self.script.write_text("// test fixture", encoding="utf-8")
        self.output = self.root / "collision"
        self.original_hash = hashlib.sha256(self.ply.read_bytes()).hexdigest()

    def generate(self, **options):
        with patch.object(collision.shutil, "which", return_value=sys.executable):
            return collision.generate_collision_mesh(
                self.ply,
                self.output,
                splat_transform_script=self.script,
                **options,
            )

    def assert_input_preserved_and_staging_removed(self):
        self.assertEqual(hashlib.sha256(self.ply.read_bytes()).hexdigest(), self.original_hash)
        self.assertEqual(list(self.root.glob(".collision-*")), [])

    def test_publishes_only_validated_room_glb_and_removes_voxel_intermediates(self):
        def execute(command, **kwargs):
            voxel = Path(command[-1])
            self.assertEqual(voxel.name, "room.voxel.json")
            voxel.write_text("{}")
            voxel.with_suffix(".bin").write_bytes(b"voxel")
            (voxel.parent / "room.collision.glb").write_bytes(minimal_glb())
            self.assertEqual(command[command.index("-V") + 1], "opacity,gt,0.2")
            self.assertEqual(command[command.index("--voxel-size") + 1], "0.05")
            self.assertEqual(command[command.index("--collision-mesh") + 1], "smooth")
            self.assertEqual(kwargs["timeout"], 300)
            self.assertEqual(kwargs["stdin"], subprocess.DEVNULL)
            self.assertIs(kwargs["stderr"], subprocess.STDOUT)

        with patch.object(collision.subprocess, "run", side_effect=execute):
            result = self.generate()
        self.assertEqual(result, self.output.resolve() / "room.collision.glb")
        self.assertEqual(result.read_bytes(), minimal_glb())
        self.assertEqual([p.name for p in self.output.iterdir()], ["room.collision.glb"])
        self.assert_input_preserved_and_staging_removed()

    def test_invalid_settings_prevent_external_execution(self):
        for options in (
            {"voxel_size": 0}, {"voxel_size": float("nan")},
            {"min_opacity": -0.1}, {"min_opacity": 1},
            {"timeout_seconds": 0}, {"timeout_seconds": float("inf")},
        ):
            with self.subTest(options=options), patch.object(collision.subprocess, "run") as execute:
                with self.assertRaises(collision.CollisionMeshError) as error:
                    self.generate(**options)
                self.assertEqual(error.exception.code, "INVALID_COLLISION_SETTINGS")
                execute.assert_not_called()

    def test_missing_invalid_input_and_existing_output_do_not_execute(self):
        for content, expected in (
            (None, "COLLISION_PLY_NOT_FOUND"),
            (b"not ply", "INVALID_COLLISION_PLY"),
        ):
            with self.subTest(code=expected), patch.object(collision.subprocess, "run") as execute:
                if content is None:
                    self.ply.unlink()
                else:
                    self.ply.write_bytes(content)
                with self.assertRaises(collision.CollisionMeshError) as error:
                    self.generate()
                self.assertEqual(error.exception.code, expected)
                execute.assert_not_called()
        self.ply.write_bytes(b"ply\nend_header\n")
        self.output.mkdir()
        sentinel = self.output / "existing"
        sentinel.write_bytes(b"preserve")
        with patch.object(collision.subprocess, "run") as execute:
            with self.assertRaises(collision.CollisionMeshError) as error:
                self.generate()
            self.assertEqual(error.exception.code, "COLLISION_OUTPUT_EXISTS")
            execute.assert_not_called()
        self.assertEqual(sentinel.read_bytes(), b"preserve")

    def test_command_failures_keep_error_codes_and_clean_staging_for_retry(self):
        for exception, expected in (
            (FileNotFoundError(), "NODE_NOT_FOUND"),
            (subprocess.TimeoutExpired("node", 1), "COLLISION_MESH_TIMEOUT"),
            (subprocess.CalledProcessError(7, "node"), "COLLISION_MESH_COMMAND_FAILED"),
        ):
            with self.subTest(code=expected):
                def fail(command, **kwargs):
                    Path(command[-1]).write_bytes(b"partial")
                    kwargs["stdout"].write(b"collision diagnostic\n")
                    raise exception

                with patch.object(collision.subprocess, "run", side_effect=fail):
                    with self.assertRaises(collision.CollisionMeshError) as error:
                        self.generate()
                self.assertEqual(error.exception.code, expected)
                if expected == "COLLISION_MESH_COMMAND_FAILED":
                    self.assertIn("collision diagnostic", str(error.exception))
                    self.assertIn("7", str(error.exception))
                self.assertFalse(self.output.exists())
                self.assert_input_preserved_and_staging_removed()

    def test_missing_or_invalid_generated_glb_is_not_published(self):
        for content, expected in ((None, "COLLISION_GLB_NOT_FOUND"), (b"broken", "INVALID_COLLISION_GLB")):
            with self.subTest(code=expected):
                def execute(command, **kwargs):
                    if content is not None:
                        (Path(command[-1]).parent / "room.collision.glb").write_bytes(content)

                with patch.object(collision.subprocess, "run", side_effect=execute):
                    with self.assertRaises(collision.CollisionMeshError) as error:
                        self.generate()
                self.assertEqual(error.exception.code, expected)
                self.assertFalse(self.output.exists())
                self.assert_input_preserved_and_staging_removed()

    def test_real_local_child_process_handles_spaced_paths_without_splat_transform(self):
        # 실제 Node.js·GPU 대신 작은 Python 실행 파일로 subprocess 경계를 검증함.
        payload = base64.b64encode(minimal_glb()).decode("ascii")
        self.script.write_text(
            "import base64, sys\nfrom pathlib import Path\n"
            "voxel = Path(sys.argv[-1])\nvoxel.write_text('{}')\n"
            f"(voxel.parent / 'room.collision.glb').write_bytes(base64.b64decode('{payload}'))\n",
            encoding="utf-8",
        )
        result = collision.generate_collision_mesh(
            self.ply,
            self.output,
            splat_transform_script=self.script,
            node_executable=sys.executable,
        )
        self.assertEqual(result.read_bytes(), minimal_glb())
        self.assert_input_preserved_and_staging_removed()


if __name__ == "__main__":
    unittest.main()
