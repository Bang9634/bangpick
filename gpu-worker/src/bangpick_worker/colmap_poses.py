"""JPG에서 카메라 위치·방향과 희소 3D 점을 추정하는 단계(COLMAP)"""

from contextlib import nullcontext
import json
from pathlib import Path
import re
import shutil
import struct
import subprocess
from tempfile import TemporaryDirectory
from typing import Literal

from .registration import registration_coverage


class ColmapError(Exception):
    """COLMAP 실행 또는 결과 확인 실패사유와 오류코드 전달."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "COLMAP_FAILED"
    ) -> None:
        super().__init__(message)
        self.code = code

class InsufficientRegisteredImagesError(ColmapError):
    """COLMAP이 등록 이미지 수가 학습 기준에 미달."""

    def __init__(
        self,
        *,
        registered_images: int,
        total_images: int,
        matching: str,
    ) -> None:
        self.registered_images = registered_images
        self.total_images = total_images
        self.matching = matching

        registered_ratio = registered_images / total_images
        super().__init__(
            f"{total_images}장 중 {registered_images}장 사용 가능 "
            f"({registered_ratio:.1%}). 학습 기준은 100장 이상 및 20% 이상",
            code="INSUFFICIENT_REGISTERED_IMAGES",
        )

def _run_colmap(executable: str, command: str, *arguments: str, timeout_seconds: float,
                experiment=None) -> str:
    """COLMAP 명령을 실행하고 단계별 실패, 시간초과를 구분."""

    if timeout_seconds <= 0:
        raise ColmapError("COLMAP 실행 제한 시간은 양수여야 합니다", code="INVALID_COLMAP_SETTINGS")

    stage_codes = {
        "feature_extractor": "COLMAP_FEATURE_EXTRACTION",
        "sequential_matcher": "COLMAP_MATCHING",
        "exhaustive_matcher": "COLMAP_MATCHING",
        "mapper": "COLMAP_MAPPING",
    }
    stage_code = stage_codes.get(command, "COLMAP_COMMAND")

    try:
        if experiment:
            stage = f"{stage_code.lower()}_help" if "--help" in arguments else stage_code.lower()
            completed = experiment.command(stage, [executable, command, *arguments], timeout=timeout_seconds)
            return completed.stdout.decode("utf-8", errors="replace")
        completed = subprocess.run(
            [executable, command, *arguments],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            encoding="utf-8",
            errors="replace",
            timeout = timeout_seconds,
        )

    except FileNotFoundError:
        raise ColmapError("PATH에서 COLMAP 실행 파일을 찾을 수 없습니다", code="COLMAP_NOT_FOUND") from None
    except subprocess.TimeoutExpired:
        raise ColmapError(f"COLMAP {command} 실행 시간 초과" f"(제한 {timeout_seconds:.1f}초)", code=f"{stage_code}_TIMEOUT") from None
    except subprocess.CalledProcessError as error:
        output = error.stdout or ""
        if isinstance(output, bytes):
            output = output.decode("utf-8", errors="replace")
        lines = output.strip().splitlines()
        detail = "\n".join([f"종료 코드 {error.returncode}", *lines[-5:]])
        raise ColmapError(f"COLMAP {command} 실행 실패\n{detail}", code=f"{stage_code}_FAILED") from None

    return completed.stdout


def _read_record_count(path: Path) -> int:
    # 추출한 COLMAP 특징점 파일(.bin)에서 8바이트씩 읽기
    if not path.is_file():
        raise ColmapError(f"COLMAP 모델 파일이 없습니다 ({path.parent.name}/{path.name})")
    
    with path.open("rb") as file:
        header = file.read(8)

    if len(header) < 8:
        raise ColmapError(f"COLMAP 모델 파일의 헤더가 잘렸습니다 ({path.parent.name}/{path.name})")
    
    return int.from_bytes(header, byteorder="little")


def estimate_camera_poses(
    images_dir: Path,
    output_dir: Path,
    *,
    matching: Literal["sequential", "exhaustive"] = "exhaustive",
    # 기본은 전수매칭

    single_camera: bool = True,
    settings=None,
    experiment=None,
    preserve: bool = False,
) -> Path:
    
    """JPG -> 각 사진을 찍은 위치와 방향을 추정, 장면의 3D 점을 계산함.
    기본은 모든 사진 쌍을 비교하는 전수 매칭이며,
    matching="sequential"을 지정하면 촬영 순서가 가까운 사진끼리 비교함.
    영상 중간에 렌즈나 줌 배율이 바뀌었다면 single_camera=False로
    카메라 내부 설정의 공유를 해제할 수 있음.
    """

    if matching not in {"sequential", "exhaustive"}:
        raise ColmapError("순차 매칭과 전수 매칭 중 하나를 지정해야 합니다")
    
    if not images_dir.is_dir():
        raise ColmapError("프레임 이미지 폴더가 없습니다")
    
    image_names = sorted(path.name for path in images_dir.glob("*.jpg") if path.is_file())

    if len(image_names) < 2:
        raise ColmapError("카메라 추정에는 JPG 프레임이 두 장 이상 필요합니다")
    
    if output_dir.exists():
        raise ColmapError("COLMAP 출력 폴더가 이미 존재합니다")

    executable = shutil.which("colmap")

    if executable is None:
        raise ColmapError("PATH에서 COLMAP 실행 파일을 찾을 수 없습니다")

    # COLMAP 작업 폴더 준비
    output_dir.parent.mkdir(parents=True, exist_ok=True)
    # 실패한 작업의 DB와 모델이 다음 실행에 섞이지 않도록 임시 폴더에서 처리함.
    workspace = nullcontext() if preserve else TemporaryDirectory(prefix=".colmap-", dir=output_dir.parent)
    with workspace as temporary:
        work_dir = output_dir.resolve() if preserve else Path(temporary).resolve()
        staged = work_dir if preserve else work_dir / "result"
        sparse_dir = staged / "sparse"
        sparse_dir.mkdir(parents=True)
        database_path = str(staged / "database.db")
        image_path = str(images_dir.resolve())

        image_list = work_dir / "images.txt"
        image_list.write_text("\n".join(image_names) + "\n", encoding="utf-8")

        command_options = {"experiment": experiment} if experiment else {}
        feature_options = []
        if settings:
            for flag, value in (
                ("--ImageReader.camera_model", settings.camera_model),
                ("--SiftExtraction.max_num_features", settings.sift_max_num_features),
                ("--SiftExtraction.peak_threshold", settings.sift_peak_threshold),
            ):
                if value is not None:
                    feature_options.extend([flag, str(value)])
        if feature_options:
            help_text = _run_colmap(executable, "feature_extractor", "--help", timeout_seconds=30,
                                    **command_options)
            unsupported = set(feature_options[::2]) - set(re.findall(r"--[\w.]+", help_text))
            if unsupported:
                raise ColmapError("Installed COLMAP does not support the selected feature settings")

        # COLMAP 실행 (JPG -> 특징점 추출 -> 매칭 -> 카메라 위치·방향 추정)
        # SIFT 특징점 정보 저장
        _run_colmap(
            executable, "feature_extractor",
            "--database_path", database_path,
            "--image_path", image_path,
            "--image_list_path", str(image_list),
            "--ImageReader.single_camera", "1" if single_camera else "0",
            *feature_options,
            timeout_seconds=1800,
            **command_options,
        )

        # 서로 다른 사진의 특징점끼리 매칭하는 단계
        matcher = f"{matching}_matcher"
        matcher_help = _run_colmap(executable, matcher, "--help", timeout_seconds=30, **command_options)
        match_limit = "--FeatureMatching.max_num_matches"

        if match_limit not in matcher_help:
            match_limit = "--SiftMatching.max_num_matches"
        if settings and match_limit not in matcher_help:
            raise ColmapError("Installed COLMAP does not expose the matching limit")
        max_matches = settings.max_num_matches if settings else 12000
        _run_colmap(executable, matcher, "--database_path", database_path, match_limit, str(max_matches),
                    timeout_seconds=1800, **command_options)
        # 특징점 매칭 상한이 32,768인데 내 GPU VRAM이 부족해서 12,000으로 낮춰놨음.
        mapping_error = None
        try:
            _run_colmap(
                executable, "mapper",
                "--database_path", database_path,
                "--image_path", image_path,
                "--output_path", str(sparse_dir),
                timeout_seconds=1800,
                **command_options,
            )
        except ColmapError as error:
            if not experiment:
                raise
            mapping_error = error

        # COLMAP 모델 검사
        models = {}
        incomplete_models = []
        for model_dir in sorted(sparse_dir.iterdir()):
            if not model_dir.is_dir():
                continue

            try:
                cameras = _read_record_count(model_dir / "cameras.bin")
                registered_images = _read_record_count(model_dir / "images.bin")
                points = _read_record_count(model_dir / "points3D.bin")
                if not cameras or not 2 <= registered_images <= len(image_names) or not points:
                    raise ColmapError(f"카메라 또는 3D 점이 유효하지 않은 COLMAP 모델입니다 ({model_dir.name})")
            except (ColmapError, OSError):
                if not mapping_error:
                    raise
                incomplete_models.append(model_dir.name)
                continue
            
            models[model_dir.name] = {"registered_images": registered_images, "points3d": points}
            if experiment:
                models[model_dir.name]["cameras"] = cameras

        if not models:
            if experiment:
                if preserve:
                    experiment.save("colmap/summary.json", {
                        "input_images": len(image_names), "matching": matching, "model_count": 0,
                        "selected_model": None, "models": {}, "incomplete_models": incomplete_models,
                        "mapping_status": "failed" if mapping_error else "no_model",
                    })
                experiment.save("registration-coverage.json", registration_coverage(image_names, None, settings.fps))
            if mapping_error:
                raise mapping_error
            raise ColmapError(
                f"{len(image_names)}장 중 0장 사용 가능. "
                "COLMAP이 모델을 생성하지 못했습니다."
            )

        # 모델이 연결할 수 있는 사진을 찾지 못하면, 모델 B로 분열
        # 모델중에서 가장 많은 프레임이 등록된 모델을 학습에 사용함.
        # 그래서 모델 분할이 적을수록 좋은데, 여기더 손봐야함.
        # 내 자취방 실험할 떄 2개로 분리되는 문제발생.
        # 결론: 모델이 분리되는 경우는 COLMAP이 사진을 연결하지 못한 경우
        selected = max(models, key=lambda name: models[name]["registered_images"])

        total_images = len(image_names)
        registered_images = models[selected]["registered_images"]
        registered_ratio = registered_images / total_images
        registration = (
            f"{total_images}장 중 {registered_images}장 사용 가능 "
            f"({registered_ratio:.1%})"
        )
        print(f"COLMAP: {registration}")

        model_path = Path("sparse") / selected
        summary = {
            "input_images": len(image_names),
            "matching": matching,
            "model_count": len(models),
            "selected_model": model_path.as_posix(),
            "models": models,
        }
        if experiment:
            summary["selection"] = "most registered images; ties use lexicographic model directory order"
            summary["mapping_status"] = "failed" if mapping_error else "succeeded"
            summary["incomplete_models"] = incomplete_models
            if preserve:
                experiment.save("colmap/summary.json", summary)
            try:
                coverage = registration_coverage(image_names, staged / model_path / "images.bin", settings.fps)
                experiment.save("registration-coverage.json", coverage)
            except (OSError, ValueError, struct.error):
                experiment.event("registration_coverage", "unavailable")

        if mapping_error:
            raise mapping_error

        # 100장 이상, 전체의 20% 이상이 모두 등록돼야 학습을 시작
        if registered_images < 100 or registered_ratio < 0.2:
            raise InsufficientRegisteredImagesError(
                registered_images=registered_images,
                total_images=total_images,
                matching=matching,
            )

        if not preserve:
            (staged / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
            staged.rename(output_dir)

    return output_dir / model_path
