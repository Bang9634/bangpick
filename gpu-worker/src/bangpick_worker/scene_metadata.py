"""PLY 좌표계의 위쪽 방향과 시작 카메라 설정을 생성함."""

from pathlib import Path
from .floor_plane import estimate_floor
import numpy as np
from .experiment import write_json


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


def generate_scene_metadata(config_path: Path, output_path: Path, *, ply_path: Path) -> Path:
    """이번 학습 설정으로 카메라 좌표를 계산하고 메타 JSON을 저장함."""
    config_path = config_path.resolve()
    output_path = output_path.resolve()

    if not config_path.is_file():
        raise SceneMetadataError("메타데이터 생성에 필요한 학습 설정 파일이 없습니다")

    if output_path.exists():
        raise SceneMetadataError("메타데이터 출력 파일이 이미 존재합니다")

    # Nerfstudio 의존성은 실제 생성 시에만 불러옴.
    try:
        import yaml
        from nerfstudio.engine.trainer import TrainerConfig
    except ImportError as error:
        raise SceneMetadataError("메타데이터 생성에는 Nerfstudio 학습 환경이 필요합니다") from error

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