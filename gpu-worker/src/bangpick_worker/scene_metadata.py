"""PLY 좌표계의 위쪽 방향과 시작 카메라 설정을 생성함.

기본값은 Worker와 같은 Python에서 생성함. BANGPICK_SCENE_METADATA_PYTHON에 다른 Python
실행 파일의 절대 경로를 지정하면 그 인터프리터에서 이 모듈의 같은 생성 함수만 실행함.
이 모듈과 의존 모듈(floor_plane, json_files)은 Python 3.10에서도
불러올 수 있어야 함.
"""

import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryFile
from .floor_plane import estimate_floor
import numpy as np
from .json_files import write_json


METADATA_PYTHON_ENV = "BANGPICK_SCENE_METADATA_PYTHON"
CHECK_TIMEOUT_SECONDS = 300
GENERATE_TIMEOUT_SECONDS = 1800

# 별도 Python에서 이 패키지 폴더의 모듈만 불러옴. 패키지 상위 폴더(설치형이면 Worker의
# site-packages)를 sys.path에 넣지 않아 Worker 환경의 다른 패키지가 섞이지 않게 함.
_CHILD_BOOTSTRAP = (
    "import sys, types\n"
    "package = types.ModuleType('bangpick_worker')\n"
    "package.__path__ = [sys.argv[1]]\n"
    "sys.modules['bangpick_worker'] = package\n"
    "from bangpick_worker.scene_metadata import _child_main\n"
    "sys.exit(_child_main(sys.argv[2:]))\n"
)


class SceneMetadataError(Exception):
    """장면 설정 생성 실패 사유를 전달함."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.code = "SCENE_METADATA_FAILED"


def _unit_vector(value) -> np.ndarray:
    """유효한 3차원 벡터를 단위 벡터로 변환함."""
    vector = np.asarray(value, dtype=np.float64)
    if vector.shape != (3,) or not np.isfinite(vector).all():
        raise SceneMetadataError("방향 벡터는 유한한 숫자 3개여야 합니다")
    length = float(np.linalg.norm(vector))
    if not np.isfinite(length) or length <= 1e-12:
        raise SceneMetadataError("방향 벡터의 길이가 유효하지 않습니다")
    return vector / length


def metadata_python() -> Path | None:
    """메타데이터 전용 Python 경로를 반환함. 설정이 없으면 None(현재 Python 사용)."""
    value = os.environ.get(METADATA_PYTHON_ENV, "").strip()
    if not value:
        return None
    path = Path(value)
    if not path.is_absolute():
        raise SceneMetadataError(f"{METADATA_PYTHON_ENV}에는 Python 실행 파일의 절대 경로를 지정해야 합니다: {value}")
    if not path.is_file():
        raise SceneMetadataError(f"{METADATA_PYTHON_ENV}의 Python 실행 파일을 찾을 수 없습니다: {value}")
    return path


def _load_dependencies():
    """메타데이터 생성에 필요한 모듈을 불러옴. 실패하면 어떤 환경에서 무엇이 실패했는지 알림."""
    try:
        import yaml
        from nerfstudio.engine.trainer import TrainerConfig
        import plyfile  # noqa: F401  바닥 추정에서 사용함.
    except Exception as error:
        # ImportError 외에 DLL 로드 실패(OSError)·초기화 오류(RuntimeError)도 같은 실패로 보고함.
        detail = getattr(error, "name", None) if isinstance(error, ImportError) else None
        raise SceneMetadataError(
            f"메타데이터 생성에는 Nerfstudio 학습 환경이 필요합니다 "
            f"(Python {sys.executable}에서 불러오지 못함: {detail or f'{type(error).__name__}: {error}'})"
        ) from error
    return yaml, TrainerConfig


def check_scene_metadata_environment() -> None:
    """학습 전에 실제로 사용할 인터프리터에서 의존성과 생성 진입점을 불러옴.

    검사는 항상 짧은 하위 프로세스에서 실행해 Worker 프로세스에 torch·Nerfstudio를 상주시키지 않음.
    전용 Python이 지정됐는데 실패하면 현재 Python으로 대체하지 않고 오류를 냄.
    """
    python = metadata_python()
    if python is None:
        # 기본 경로는 같은 Python에서 생성하므로 PYTHONPATH 등 환경도 그대로 둠(-P는 현재 폴더만 제외).
        output = _run_child(_current_python(), ["check"], "환경 검사",
                            timeout_seconds=CHECK_TIMEOUT_SECONDS, isolated=False)
    else:
        output = _run_child(python, ["check"], "환경 검사", timeout_seconds=CHECK_TIMEOUT_SECONDS)
    if _CHECK_MARKER not in output:
        raise SceneMetadataError(
            f"메타데이터 환경 검사 결과를 확인하지 못했습니다 (Python {python or _current_python()})")
    print(output.strip())


def generate_scene_metadata(config_path: Path, output_path: Path, *, ply_path: Path) -> Path:
    """이번 학습 설정으로 카메라 좌표를 계산하고 메타 JSON을 저장함."""
    python = metadata_python()
    if python is None:
        return _generate_in_process(config_path, output_path, ply_path=ply_path)

    config_path = config_path.resolve()
    output_path = output_path.resolve()
    ply_path = ply_path.resolve()
    _check_paths(config_path, output_path)
    try:
        output = _run_child(python, ["generate", str(config_path), str(output_path), str(ply_path)],
                            "생성", timeout_seconds=GENERATE_TIMEOUT_SECONDS)
        _validate_output(output_path)
    except BaseException:
        # 실패한 하위 프로세스가 남긴 파일을 성공 결과로 쓰지 않음. 삭제 실패가 원래 오류를 가리지 않게 함.
        try:
            output_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    if output.strip():
        print(output.strip())
    return output_path


def _current_python() -> Path:
    return Path(sys.executable)


def _check_paths(config_path: Path, output_path: Path) -> None:
    if not config_path.is_file():
        raise SceneMetadataError("메타데이터 생성에 필요한 학습 설정 파일이 없습니다")

    if output_path.exists():
        raise SceneMetadataError("메타데이터 출력 파일이 이미 존재합니다")


def _validate_output(output_path: Path) -> None:
    try:
        metadata = json.loads(output_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise SceneMetadataError("별도 Python이 메타데이터 파일을 만들지 않았거나 JSON이 아닙니다") from None
    if not isinstance(metadata, dict) or type(metadata.get("schemaVersion")) is not int \
            or metadata["schemaVersion"] != 1 or not isinstance(metadata.get("up"), list) \
            or not isinstance(metadata.get("startCamera"), dict) or "floor" not in metadata:
        raise SceneMetadataError("별도 Python이 만든 메타데이터 형식이 올바르지 않습니다")


def _child_environment() -> dict:
    environment = os.environ.copy()
    # 처리 명령을 직접 실행한 경우에도 Worker 토큰을 하위 프로세스에 넘기지 않음.
    environment.pop("BANGPICK_MEDIA_WORKER_TOKEN", None)
    environment.pop(METADATA_PYTHON_ENV, None)
    return environment


def _run_child(python: Path, arguments: list[str], stage: str, *, timeout_seconds: float,
               isolated: bool = True) -> str:
    """하위 Python을 실행하고 출력을 반환함.

    train_3dgs의 Nerfstudio 실행처럼 인자 리스트·로그 임시 파일·제한 시간을 쓰고, 종료는
    supervisor의 프로세스 트리 정리를 재사용함. Windows venv의 python.exe는 실제 인터프리터를
    자식으로 띄우는 런처라 직접 자식만 종료하면 손자가 남기 때문임.
    """
    from .supervisor import _stop_process

    # -I: PYTHONPATH·사용자 site-packages·현재 폴더 제외. -P: 현재 폴더만 제외(3.11+, 기본 경로용).
    # -X utf8: -I가 PYTHONIOENCODING을 무시하므로 Windows 코드페이지와 무관하게 UTF-8로 로그를 씀.
    options = ["-I"] if isolated else ["-P"]
    command = [str(python), *options, "-X", "utf8", "-c", _CHILD_BOOTSTRAP,
               str(Path(__file__).resolve().parent), *arguments]
    process_options = {}
    if os.name == "nt":
        process_options["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        process_options["start_new_session"] = True
    with TemporaryFile() as log:
        try:
            process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                       env=_child_environment(), **process_options)
        except OSError as error:
            raise SceneMetadataError(f"메타데이터 {stage}용 Python을 실행할 수 없습니다: {python} ({error})") from None
        timed_out = False
        try:
            try:
                returncode = process.wait(timeout=timeout_seconds)
            except subprocess.TimeoutExpired:
                timed_out = True
        finally:
            try:
                _stop_process(process)
            except Exception as error:
                raise SceneMetadataError(
                    f"메타데이터 {stage} 프로세스를 정리하지 못했습니다 (Python {python}): {error}") from None
        output = _log_tail(log)
    if timed_out:
        raise SceneMetadataError(f"메타데이터 {stage} 시간 초과 (제한 {timeout_seconds:.1f}초, Python {python})")
    if returncode != 0:
        detail = "\n".join(output.strip().splitlines()[-15:])
        raise SceneMetadataError(f"메타데이터 {stage} 실패 (Python {python}, 종료 코드 {returncode})\n{detail}")
    return output


def _log_tail(log) -> str:
    log.seek(max(0, log.tell() - 8192))
    return log.read().decode("utf-8", errors="replace")


_CHECK_MARKER = "Scene metadata environment OK"


def _child_main(arguments: list[str]) -> int:
    """별도 Python에서 실행되는 진입점. 성공하면 0, 확인된 실패면 1을 반환함."""
    try:
        if arguments == ["check"]:
            _load_dependencies()
            print(f"{_CHECK_MARKER}: Python {sys.version.split()[0]} ({sys.executable})")
            return 0
        if len(arguments) == 4 and arguments[0] == "generate":
            config_path, output_path, ply_path = (Path(value) for value in arguments[1:])
            _generate_in_process(config_path, output_path, ply_path=ply_path)
            return 0
    except SceneMetadataError as error:
        cause = error.__cause__
        print(f"{error}" + (f": {type(cause).__name__}: {cause}" if cause else ""), file=sys.stderr)
        return 1
    print("Unknown scene metadata command", file=sys.stderr)
    return 2


def _generate_in_process(config_path: Path, output_path: Path, *, ply_path: Path) -> Path:
    """현재 Python에서 카메라 좌표·바닥을 계산해 JSON을 저장함. 두 실행 경로가 공유함."""
    config_path = config_path.resolve()
    output_path = output_path.resolve()
    _check_paths(config_path, output_path)

    # Nerfstudio 의존성은 실제 생성 시에만 불러옴.
    yaml, TrainerConfig = _load_dependencies()

    try:
        # Worker가 이번 학습에서 생성한 config.yml만 입력으로 사용함.
        config = yaml.load(config_path.read_text(encoding="utf-8"), Loader=yaml.Loader)

        if not isinstance(config, TrainerConfig):
            raise SceneMetadataError("Nerfstudio 학습 설정 파일이 아닙니다")

        manager_config = config.pipeline.datamanager
        parser_config = manager_config.dataparser

        # 학습 DataManager와 같은 데이터 경로를 사용함.
        if manager_config.data is not None:
            parser_config.data = Path(manager_config.data)

        if parser_config.orientation_method != "up":
            raise SceneMetadataError("현재 메타데이터 생성은 up 정렬 설정을 지원합니다")

        parser = parser_config.setup()
        parsed = parser.get_dataparser_outputs(split="train")

        poses = (
            parsed.cameras.camera_to_worlds
            .detach()
            .cpu()
            .numpy()
        )

        if len(poses) == 0 or not np.isfinite(poses).all():
            raise SceneMetadataError("시작 위치로 사용할 유효한 카메라 좌표가 없습니다")

        # Nerfstudio의 up 정렬이 적용된 PLY는 +Z가 위쪽임.
        up = np.array([0.0, 0.0, 1.0])

        # 촬영 순서의 중앙 부근에서 시작 카메라를 선택함.
        middle = len(poses) // 2
        candidates = sorted(range(len(poses)), key=lambda index: abs(index - middle))

        start_camera = None

        for index in candidates:
            pose = poses[index]

            # Nerfstudio 카메라는 로컬 -Z 방향을 바라봄.
            forward = _unit_vector(-pose[:, 2])
            horizontal = forward - up * np.dot(forward, up)

            # 위·아래만 보는 카메라는 수평 시선을 정하기 어려워 제외함.
            if np.linalg.norm(horizontal) <= 1e-6:
                continue

            start_camera = {
                "position": pose[:, 3].astype(float).tolist(),
                "forward": forward.tolist(),
                "sourceImage": parsed.image_filenames[index].name,
            }
            break

        if start_camera is None:
            raise SceneMetadataError("수평 시선을 정할 시작 카메라가 없습니다")

        floor = estimate_floor(
            ply_path,
            up,
            camera_positions=poses[:, :3, 3],
        )

        metadata = {
            "schemaVersion": 1,
            "up": up.tolist(),
            "startCamera": start_camera,
            "floor": floor,
        }

        output_path.parent.mkdir(
            parents=True,
            exist_ok=True,
        )

        # 기존 원자적 JSON 저장 함수를 재사용함.
        write_json(output_path, metadata)

        return output_path

    except SceneMetadataError:
        raise
    except (OSError, ValueError, TypeError, AttributeError, KeyError, RuntimeError, AssertionError, ImportError, yaml.YAMLError) as error:
        raise SceneMetadataError("학습 설정에서 장면 메타데이터를 생성하지 못했습니다") from error