"""메타데이터 전용 Python(BANGPICK_SCENE_METADATA_PYTHON) 분리 실행을 검증함.

Windows에서 Worker(Python 3.11)와 Nerfstudio(Python 3.10)를 다른 환경에 두는 구성을
재현하기 위해, 공백이 들어간 경로에 별도 가상 환경을 만들고 그 인터프리터로 실행함.
별도 환경에는 NumPy·plyfile 복사본과 가짜 yaml·Nerfstudio만 넣고 Worker 패키지는 넣지 않음.
"""
import ast
import builtins
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import shutil
import sys
import sysconfig
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import venv

import numpy as np
import plyfile as worker_plyfile
from plyfile import PlyData, PlyElement

from bangpick_worker import __main__ as cli
from bangpick_worker import scene_metadata
from bangpick_worker.scene_metadata import METADATA_PYTHON_ENV, SceneMetadataError
from test_process_next import write_fake_metadata_modules

# 별도 인터프리터가 불러올 yaml 대체본. Nerfstudio 학습 설정 대신 카메라 3대를 가진 설정을 만듦.
FAKE_YAML = '''
import importlib.machinery, json, os, sys, time
import numpy as np
from pathlib import Path
from types import SimpleNamespace
from nerfstudio.engine.trainer import TrainerConfig

Loader = object
YAMLError = type("YAMLError", (Exception,), {})


class _Tensor:
    def __init__(self, value):
        self.value = value
    def detach(self):
        return self
    def cpu(self):
        return self
    def numpy(self):
        return self.value


class _Parser:
    def get_dataparser_outputs(self, split):
        poses = np.zeros((3, 3, 4))
        for index in range(3):
            poses[index, :, :3] = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]
            poses[index, :, 3] = [index, 0, 0]
        return SimpleNamespace(cameras=SimpleNamespace(camera_to_worlds=_Tensor(poses)),
                               image_filenames=[Path(f"frame_{i}.jpg") for i in range(3)])


class _ParserConfig:
    orientation_method = "up"
    data = None
    def setup(self):
        return _Parser()


def load(text, Loader):
    record = os.environ.get("FAKE_RECORD")
    if record:
        Path(record).write_text(json.dumps({
            "executable": sys.executable,
            "token": "BANGPICK_MEDIA_WORKER_TOKEN" in os.environ,
            "flags_isolated": sys.flags.isolated,
            "utf8_mode": sys.flags.utf8_mode,
            "worker_modules": sorted(name for name in sys.modules if name.startswith("bangpick_worker")),
            "worker_installed": importlib.machinery.PathFinder.find_spec("bangpick_worker") is not None,
        }), encoding="utf-8")
    mode = os.environ.get("FAKE_MODE")
    if mode in ("fail_after_write", "sleep"):
        Path(sys.argv[-2]).write_text("partial", encoding="utf-8")
    if mode == "fail_after_write":
        raise RuntimeError("simulated metadata crash")
    if mode == "sleep":
        time.sleep(30)
    config = TrainerConfig()
    config.pipeline = SimpleNamespace(datamanager=SimpleNamespace(data=None, dataparser=_ParserConfig()))
    return config
'''

# 하위 프로세스가 불러오는 Worker 모듈. 이 목록이 늘면 Python 3.10 호환 유지 범위도 늘어남.
CHILD_MODULES = ["bangpick_worker", "bangpick_worker.floor_plane",
                 "bangpick_worker.json_files", "bangpick_worker.scene_metadata"]


def copy_package(module, target: Path) -> None:
    """패키지(또는 단일 모듈)와 Windows 휠의 동반 DLL 폴더만 복사함."""
    source = Path(module.__file__).resolve()
    if source.name == "__init__.py":
        shutil.copytree(source.parent, target / source.parent.name,
                        ignore=shutil.ignore_patterns("__pycache__", "tests"))
        libs = source.parent.with_name(source.parent.name + ".libs")
        if libs.is_dir():
            shutil.copytree(libs, target / libs.name)
    else:
        shutil.copy2(source, target / source.name)


def make_interpreter(root: Path, dependencies: Path, *, with_modules: bool) -> Path:
    """공백이 있는 경로에 별도 가상 환경을 만들고 python 실행 파일 경로를 반환함."""
    environment = root / "Nerfstudio Env 3.10"
    venv.create(environment, with_pip=False, symlinks=os.name != "nt")
    site_packages = Path(sysconfig.get_path("purelib", vars={"base": str(environment), "platbase": str(environment)}))
    site_packages.mkdir(parents=True, exist_ok=True)
    paths = [str(dependencies)]
    if with_modules:
        modules = write_fake_metadata_modules(root)
        (modules / "yaml.py").write_text(FAKE_YAML, encoding="utf-8")
        paths.insert(0, str(modules))
    (site_packages / "bangpick-test.pth").write_text("\n".join(paths) + "\n", encoding="utf-8")
    executable = environment / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    assert executable.is_file(), executable
    return executable


_temporary = None
PYTHON = None
PYTHON_WITHOUT_MODULES = None


def setUpModule():
    global _temporary, PYTHON, PYTHON_WITHOUT_MODULES
    _temporary = TemporaryDirectory()
    root = Path(_temporary.name)
    dependencies = root / "deps"
    dependencies.mkdir()
    copy_package(np, dependencies)
    copy_package(worker_plyfile, dependencies)
    (root / "ready").mkdir()
    (root / "missing").mkdir()
    PYTHON = make_interpreter(root / "ready", dependencies, with_modules=True)
    PYTHON_WITHOUT_MODULES = make_interpreter(root / "missing", dependencies, with_modules=False)


def tearDownModule():
    _temporary.cleanup()


def without_configured_python():
    return patch.dict(os.environ, {METADATA_PYTHON_ENV: ""})


def write_ply(path: Path) -> Path:
    rng = np.random.default_rng(3)
    points = rng.uniform(-1, 1, (20000, 3))
    points[:, 2] = -0.5 + rng.normal(0, 0.0005, 20000)
    vertices = np.empty(len(points), dtype=[(name, "f4") for name in ("x", "y", "z", "opacity")])
    for index, name in enumerate(("x", "y", "z")):
        vertices[name] = points[:, index]
    vertices["opacity"] = 4.0
    PlyData([PlyElement.describe(vertices, "vertex")]).write(path)
    return path


class SeparateInterpreterTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        # Windows 경로의 공백을 재현함.
        self.root = Path(temporary.name) / "run dir with spaces"
        self.root.mkdir()
        self.config = self.root / "config.yml"
        self.config.write_text("generated config", encoding="utf-8")
        self.output = self.root / "room.meta.json"
        self.ply = write_ply(self.root / "room.ply")
        self.record = self.root / "record.json"

    def generate(self, python, **environment):
        values = {METADATA_PYTHON_ENV: str(python), "FAKE_RECORD": str(self.record), **environment}
        with patch.dict(os.environ, values), redirect_stdout(StringIO()) as stdout:
            result = scene_metadata.generate_scene_metadata(self.config, self.output, ply_path=self.ply)
        return result, stdout.getvalue()

    def test_configured_interpreter_generates_same_metadata_without_token(self):
        result, stdout = self.generate(PYTHON, BANGPICK_MEDIA_WORKER_TOKEN="secret-token",
                                       PYTHONIOENCODING="ascii")
        self.assertEqual(result, self.output.resolve())
        metadata = json.loads(self.output.read_text(encoding="utf-8"))
        self.assertEqual(metadata["schemaVersion"], 1)
        self.assertEqual(metadata["up"], [0, 0, 1])
        self.assertEqual(metadata["startCamera"],
                         {"position": [1, 0, 0], "forward": [0, 1, 0], "sourceImage": "frame_1.jpg"})
        self.assertIsNotNone(metadata["floor"])
        self.assertIn("Floor estimation:", stdout)
        record = json.loads(self.record.read_text(encoding="utf-8"))
        self.assertEqual(os.path.normcase(record["executable"]), os.path.normcase(str(PYTHON)))
        self.assertFalse(record["token"])
        self.assertEqual(record["flags_isolated"], 1)
        self.assertEqual(record["utf8_mode"], 1)
        # 별도 환경에는 Worker 패키지가 없고, 패키지 폴더의 필요한 모듈만 불러옴.
        self.assertFalse(record["worker_installed"])
        self.assertEqual(record["worker_modules"], CHILD_MODULES)

    def test_configured_check_loads_entry_point_in_that_interpreter(self):
        with patch.dict(os.environ, {METADATA_PYTHON_ENV: str(PYTHON)}), redirect_stdout(StringIO()) as stdout:
            scene_metadata.check_scene_metadata_environment()
        self.assertIn("Scene metadata environment OK", stdout.getvalue())
        self.assertIn(str(PYTHON), stdout.getvalue())

    def test_missing_dependency_names_interpreter_and_module_without_fallback(self):
        with patch.dict(os.environ, {METADATA_PYTHON_ENV: str(PYTHON_WITHOUT_MODULES)}), \
                patch.object(scene_metadata, "_load_dependencies") as current_python:
            with self.assertRaises(SceneMetadataError) as caught:
                scene_metadata.check_scene_metadata_environment()
        message = str(caught.exception)
        self.assertEqual(caught.exception.code, "SCENE_METADATA_FAILED")
        self.assertIn(str(PYTHON_WITHOUT_MODULES), message)
        self.assertIn("yaml", message)
        # 한글 메시지가 깨지지 않고 전달됨(-X utf8).
        self.assertIn("불러오지 못함", message)
        current_python.assert_not_called()

    def test_child_failure_is_reported_and_partial_output_removed(self):
        with self.assertRaises(SceneMetadataError) as caught:
            self.generate(PYTHON, FAKE_MODE="fail_after_write")
        self.assertEqual(caught.exception.code, "SCENE_METADATA_FAILED")
        self.assertIn("종료 코드 1", str(caught.exception))
        self.assertIn("simulated metadata crash", str(caught.exception))
        self.assertFalse(self.output.exists())

    def test_cleanup_error_does_not_hide_metadata_failure(self):
        original = Path.unlink

        def locked(path, *args, **kwargs):
            if path.name == "room.meta.json":
                raise PermissionError("file is in use")
            return original(path, *args, **kwargs)

        with patch.object(Path, "unlink", locked), self.assertRaises(SceneMetadataError):
            self.generate(PYTHON, FAKE_MODE="fail_after_write")

    def test_child_timeout_stops_process_and_removes_partial_output(self):
        with patch.object(scene_metadata, "GENERATE_TIMEOUT_SECONDS", 3), \
                self.assertRaises(SceneMetadataError) as caught:
            self.generate(PYTHON, FAKE_MODE="sleep")
        self.assertIn("시간 초과", str(caught.exception))
        self.assertFalse(self.output.exists())

    def test_invalid_child_output_is_not_accepted(self):
        def fake_child(*args, **kwargs):
            self.output.write_text(json.dumps({"schemaVersion": True, "up": [0, 0, 1],
                                               "startCamera": {}, "floor": None}), encoding="utf-8")
            return ""
        with patch.object(scene_metadata, "_run_child", side_effect=fake_child), \
                self.assertRaises(SceneMetadataError):
            self.generate(PYTHON)
        self.assertFalse(self.output.exists())

    def test_existing_output_is_kept_and_rejected_before_starting_child(self):
        self.output.write_text("previous", encoding="utf-8")
        with patch.object(scene_metadata.subprocess, "Popen") as popen, self.assertRaises(SceneMetadataError):
            self.generate(PYTHON)
        popen.assert_not_called()
        self.assertEqual(self.output.read_text(encoding="utf-8"), "previous")


class InterpreterSelectionTests(unittest.TestCase):
    def test_default_generates_in_current_python_without_subprocess(self):
        with without_configured_python(), \
                patch.object(scene_metadata, "_generate_in_process", return_value=Path("out")) as in_process, \
                patch.object(scene_metadata.subprocess, "Popen") as popen:
            result = scene_metadata.generate_scene_metadata(Path("config.yml"), Path("out"), ply_path=Path("room.ply"))
        self.assertEqual(result, Path("out"))
        in_process.assert_called_once_with(Path("config.yml"), Path("out"), ply_path=Path("room.ply"))
        popen.assert_not_called()

    def test_default_check_runs_current_python_in_short_child(self):
        with without_configured_python(), patch.object(scene_metadata, "_current_python", return_value=PYTHON_WITHOUT_MODULES):
            with self.assertRaises(SceneMetadataError) as caught:
                scene_metadata.check_scene_metadata_environment()
        self.assertIn(str(PYTHON_WITHOUT_MODULES), str(caught.exception))
        self.assertIn("yaml", str(caught.exception))

    def test_check_requires_success_marker(self):
        with without_configured_python(), patch.object(scene_metadata, "_run_child", return_value="done\n"):
            with self.assertRaises(SceneMetadataError):
                scene_metadata.check_scene_metadata_environment()

    def test_non_import_load_errors_are_metadata_failures(self):
        original = builtins.__import__

        def failing_import(name, *args, **kwargs):
            if name == "yaml":
                raise OSError("DLL load failed")
            return original(name, *args, **kwargs)

        with patch.object(builtins, "__import__", failing_import), self.assertRaises(SceneMetadataError) as caught:
            scene_metadata._load_dependencies()
        self.assertIn("DLL load failed", str(caught.exception))

    def test_invalid_configured_paths_fail_without_fallback(self):
        with TemporaryDirectory() as temporary:
            for value in ("python.exe", str(Path(temporary) / "missing dir" / "python.exe")):
                with self.subTest(value=value), patch.dict(os.environ, {METADATA_PYTHON_ENV: value}), \
                        patch.object(scene_metadata, "_load_dependencies") as current_python, \
                        patch.object(scene_metadata.subprocess, "Popen") as popen:
                    with self.assertRaises(SceneMetadataError) as caught:
                        scene_metadata.check_scene_metadata_environment()
                    self.assertIn(METADATA_PYTHON_ENV, str(caught.exception))
                    current_python.assert_not_called()
                    popen.assert_not_called()

    def test_child_modules_parse_as_python_310(self):
        package = Path(scene_metadata.__file__).resolve().parent
        for name in CHILD_MODULES[1:]:
            path = package / f"{name.rsplit('.', 1)[1]}.py"
            with self.subTest(module=name):
                ast.parse(path.read_text(encoding="utf-8"), filename=str(path), feature_version=(3, 10))


class PreflightCommandTests(unittest.TestCase):
    def run_build(self, root, environment):
        values = {"BANGPICK_INPUT_VIDEO": str(root / "source.mp4"), "BANGPICK_OUTPUT_PLY": str(root / "room.ply"),
                  "BANGPICK_SPLAT_TRANSFORM_SCRIPT": "cli.mjs", **environment}
        with (
            patch.dict(os.environ, values, clear=True),
            patch.object(sys, "argv", ["worker", "build-3d-scene"]),
            patch.object(scene_metadata, "_current_python", return_value=PYTHON_WITHOUT_MODULES),
            patch.object(cli, "resolve_collision_tools", return_value=(Path("cli.mjs"), "node")),
            patch.object(cli, "build_3d_scene") as build,
            patch.object(cli, "generate_collision_mesh") as collision,
            redirect_stderr(StringIO()) as stderr,
            self.assertRaises(SystemExit) as caught,
        ):
            cli.main()
        return caught.exception.code, build, collision, stderr.getvalue()

    def test_build_stops_before_expensive_stages_when_environment_is_invalid(self):
        cases = {
            "missing configured python": {METADATA_PYTHON_ENV: "C:/Missing Dir/python.exe" if os.name == "nt"
                                          else "/missing dir/python"},
            "missing module in current python": {},
        }
        for name, environment in cases.items():
            with self.subTest(name), TemporaryDirectory() as temporary:
                root = Path(temporary)
                code, build, collision, stderr = self.run_build(root, environment)
                self.assertEqual(code, 1)
                self.assertEqual(json.loads((root / "failure.json").read_text())["code"], "SCENE_METADATA_FAILED")
                self.assertRegex(stderr, "메타데이터|BANGPICK_SCENE_METADATA_PYTHON")
                build.assert_not_called()
                collision.assert_not_called()

    def queue_command(self, action, processor, environment):
        argv = ["worker", action, "--work-dir", "work", "--", *processor]
        with (
            patch.dict(os.environ, environment, clear=True),
            patch.object(sys, "argv", argv),
            patch.object(scene_metadata, "_current_python", return_value=PYTHON_WITHOUT_MODULES),
            patch.object(cli, "run") as run,
            patch.object(cli, "Transfers"),
            redirect_stderr(StringIO()) as stderr,
        ):
            try:
                cli.main()
                code = 0
            except SystemExit as error:
                code = error.code
        return code, run, stderr.getvalue()

    def test_queue_checks_configured_python_before_claiming(self):
        for action in ("work-loop", "process-next"):
            with self.subTest(action=action):
                code, run, stderr = self.queue_command(
                    action, ["other-python", "-m", "bangpick_worker", "build-3d-scene"],
                    {METADATA_PYTHON_ENV: "relative/python"})
                self.assertEqual(code, 1)
                self.assertIn("before claiming", stderr)
                run.assert_not_called()

    def test_queue_checks_same_python_and_skips_other_processors(self):
        code, run, _ = self.queue_command("work-loop", [sys.executable, "-m", "bangpick_worker", "build-3d-scene"], {})
        self.assertEqual(code, 1)
        run.assert_not_called()
        for processor in (["other-python", "-m", "bangpick_worker", "build-3d-scene"], ["python", "custom.py"]):
            with self.subTest(processor=processor):
                code, run, _ = self.queue_command("work-loop", processor, {})
                self.assertEqual(code, 0)
                run.assert_called_once()


@unittest.skipUnless(os.getenv("BANGPICK_TEST_METADATA_PYTHON"),
                     "BANGPICK_TEST_METADATA_PYTHON에 실제 Nerfstudio Python 경로를 지정하면 실행함")
class RealNerfstudioInterpreterTests(unittest.TestCase):
    """실제 Nerfstudio 환경(예: Windows의 Python 3.10)에서 의존성과 진입점을 불러오는지 확인함."""

    def test_real_interpreter_passes_environment_check(self):
        with patch.dict(os.environ, {METADATA_PYTHON_ENV: os.environ["BANGPICK_TEST_METADATA_PYTHON"]}), \
                redirect_stdout(StringIO()) as stdout:
            scene_metadata.check_scene_metadata_environment()
        self.assertIn("Scene metadata environment OK", stdout.getvalue())


if __name__ == "__main__":
    unittest.main()
