"""3DGS로 학습 후 PLY로 내보냄"""

from contextlib import nullcontext
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory, TemporaryFile
from .scene_metadata import generate_scene_metadata
from .experiment import observe


class TrainingError(Exception):
    """3DGS 학습 또는 PLY 내보내기 실패 사유와 오류 코드를 전달."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "TRAINING_FAILED",
    ) -> None:
        super().__init__(message)
        self.code = code

# Nerfstudio 명령 실행과 로그 처리
def _run_nerfstudio(command: list[str], stage: str, *, timeout_seconds: float, experiment=None) -> str:

    if timeout_seconds <= 0:
        raise TrainingError("Nerfstudio 실행 제한 시간은 양수여야 합니다", code="INVALID_NERFSTUDIO_SETTINGS")

    help_query = stage == "CLI 도움말"
    stage_codes = {"학습": "TRAINING", "PLY 내보내기": "EXPORT"}
    stage_code = stage_codes.get(stage, "NERFSTUDIO")

    with (nullcontext() if experiment else TemporaryFile()) as log:
        try:
            if experiment:
                name = "training_help" if help_query else stage_code.lower()
                result = experiment.command(name, command, timeout=timeout_seconds)
                return result.stdout.decode("utf-8", errors="replace")
            if help_query:
                completed = subprocess.run(command, check=True, stdin=subprocess.DEVNULL,
                                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                           timeout=timeout_seconds)
                return completed.stdout.decode("utf-8", errors="replace")
            subprocess.run(command, check=True, stdin=subprocess.DEVNULL, stdout=log,
                           stderr=subprocess.STDOUT, timeout=timeout_seconds)

        except FileNotFoundError:
            raise TrainingError(f"Nerfstudio {stage} 실행파일을 실행할 수 없습니다", code="NERFSTUDIO_NOT_FOUND") from None
        except subprocess.TimeoutExpired:
            raise TrainingError(f"Nerfstudio {stage} 실행 시간 초과 (제한 {timeout_seconds:.1f}초)", code=f"{stage_code}_TIMEOUT") from None
        except subprocess.CalledProcessError as error:
            output = _log_text(log, tail=True) if log else (error.output or b"").decode("utf-8", errors="replace")
            lines = output.strip().splitlines()
            detail = "\n".join(lines[-15:])
            raise TrainingError(f"Nerfstudio {stage} 실패" f"(종료 코드 {error.returncode})\n{detail}", code=f"{stage_code}_FAILED") from None
    return ""


def _log_text(log, *, tail=False):
    log.seek(max(0, log.tell() - 8192) if tail else 0)
    return log.read().decode("utf-8", errors="replace")


def _prepare_downscaled_images(images_dir, factor, experiment):
    downscaled = images_dir.with_name(f"{images_dir.name}_{factor}")
    downscaled.mkdir()
    command = [
        "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror", "-noautorotate",
        "-start_number", "1", "-i", str(images_dir / "frame_%06d.jpg"),
        "-vf", f"scale=trunc(iw/{factor}):trunc(ih/{factor})", "-q:v", "2",
        str(downscaled / "frame_%06d.jpg"),
    ]
    try:
        if experiment:
            experiment.command("training_downscale", command, timeout=1800)
        else:
            subprocess.run(command, check=True, timeout=1800)
    except (OSError, subprocess.SubprocessError):
        raise TrainingError("Could not prepare the configured training image sizes",
                            code="INVALID_TRAINING_SETTINGS") from None
    if {path.name for path in images_dir.glob("*.jpg")} != {path.name for path in downscaled.glob("*.jpg")}:
        raise TrainingError("Downscaled training image set is incomplete", code="INVALID_TRAINING_SETTINGS")

# 내보낸 PLY가 가우시안 속성을 갖고 있는지 확인
def _validate_gaussian_ply(path: Path) -> None:
    """Nerfstudio가 내보낸 PLY의 가우시안 속성과 데이터 크기를 확인"""
    if not path.is_file():
        raise TrainingError("Nerfstudio가 PLY 파일을 생성하지 않았습니다", code="PLY_NOT_FOUND")

    with path.open("rb") as file:
        header, end_marker, _ = file.read(16_384).partition(b"end_header\n")
    lines = header.splitlines()

    if not end_marker or lines[:2] != [b"ply", b"format binary_little_endian 1.0"]:
        raise TrainingError("PLY 헤더가 올바르지 않습니다", code="INVALID_PLY_HEADER")

    vertex_count = next((line.split()[-1] for line in lines if line.startswith(b"element vertex ")), b"")
    properties = {line.removeprefix(b"property float ") for line in lines if line.startswith(b"property float ")}
    required = {
        b"x", b"y", b"z", b"opacity", b"f_dc_0", b"f_dc_1", b"f_dc_2",
        b"scale_0", b"scale_1", b"scale_2", b"rot_0", b"rot_1", b"rot_2", b"rot_3",
    }
    if not vertex_count.isdigit() or int(vertex_count) == 0 or not required.issubset(properties):
        raise TrainingError("PLY에 필요한 가우시안 데이터가 없습니다", code="INVALID_GAUSSIAN_DATA")

    # Nerfstudio가 가우시안 속성값을 float32로 저장해기 때문에, flaot32로 저장
    expected_size = len(header) + len(end_marker) + int(vertex_count) * len(properties) * 4
    if path.stat().st_size != expected_size:
        raise TrainingError("PLY 데이터 크기가 헤더에 기록된 가우시안 수와 맞지 않습니다", code="PLY_SIZE_MISMATCH")

# 학습 시작 전 검사
def train_3dgs(
    images_dir: Path,
    colmap_model_dir: Path,
    output_dir: Path,
    *,
    max_iterations: int = 20_000,
    settings=None,
    experiment=None,
    preserve: bool = False,
) -> Path:
    """선택한 COLMAP 모델로 Splatfacto를 학습하고 room.ply 경로를 반환"""
    if max_iterations <= 0:
        raise TrainingError("학습 스텝은 1 이상이어야 합니다", code="INVALID_TRAINING_SETTINGS")
    
    if not images_dir.is_dir() or not any(path.is_file() for path in images_dir.glob("*.jpg")):
        raise TrainingError("학습할 JPG가 있는 폴더를 찾을 수 없습니다", code="TRAINING_IMAGES_NOT_FOUND")
    
    for filename in ("cameras.bin", "images.bin", "points3D.bin"):
        if not (colmap_model_dir / filename).is_file():
            raise TrainingError(f"COLMAP 모델에 {filename} 파일이 없습니다", code="COLMAP_MODEL_FILES_MISSING")
        
    if output_dir.exists():
        raise TrainingError("3DGS 출력 폴더가 이미 존재합니다", code="TRAINING_OUTPUT_EXISTS")

    trainer = shutil.which("ns-train")
    exporter = shutil.which("ns-export")

    if trainer is None or exporter is None:
        raise TrainingError("PATH에서 ns-train과 ns-export를 찾을 수 있어야 합니다", code="NERFSTUDIO_NOT_FOUND")

    output_dir.parent.mkdir(parents=True, exist_ok=True)
    images_dir = images_dir.resolve()
    colmap_model_dir = colmap_model_dir.resolve()

    # 학습 설정과 체크포인트는 내보내기까지 사용하고, 검증한 PLY만 최종 위치에 옮김.
    workspace = nullcontext() if preserve else TemporaryDirectory(prefix=".3dgs-", dir=output_dir.parent)
    with workspace as temporary:
        work_dir = output_dir.parent / "training" if preserve else Path(temporary).resolve()
        runs_dir = work_dir if preserve else work_dir / "runs"
        run_dir = runs_dir / "scene" / "splatfacto" / "train"
        export_dir = output_dir if preserve else work_dir / "export"
        command_options = {"experiment": experiment} if experiment else {}
        overrides = settings.training_options() if settings else {}
        downscale = settings.downscale_factor if settings else 1
        if overrides or preserve:
            try:
                help_text = _run_nerfstudio([trainer, "splatfacto", "--help"], "CLI 도움말",
                                            timeout_seconds=60, **command_options)
            except TrainingError:
                if overrides:
                    raise
                help_text = ""
            available = set(re.findall(r"--[\w.\-]+", help_text))
            if overrides.keys() - available:
                raise TrainingError("Installed Nerfstudio does not support the selected training settings",
                                    code="INVALID_TRAINING_SETTINGS")
            if preserve:
                retention = {"--steps-per-save": 5000, "--save-only-latest-checkpoint": False}
                if retention.keys() <= available:
                    overrides.update(retention)
                else:
                    experiment.event("artifact_storage", "incomplete", reason="checkpoint_retention_unavailable")
        if downscale > 1:
            _prepare_downscaled_images(images_dir, downscale, experiment)
        training_options = [argument for flag, value in overrides.items() for argument in (flag, str(value))]

        _run_nerfstudio(
            [
                trainer, "splatfacto",
                "--data", str(images_dir.parent),
                "--output-dir", str(runs_dir),
                "--experiment-name", "scene",
                "--timestamp", "train",
                "--max-num-iterations", str(max_iterations),
                "--vis", "tensorboard",
                *training_options,
                "colmap",
                "--images-path", str(images_dir),
                "--colmap-path", str(colmap_model_dir),
                "--downscale-factor", str(downscale),
            ],
            "학습",
            timeout_seconds=3600,
            **command_options,
        )

        config = run_dir / "config.yml"
        if not config.is_file():
            raise TrainingError("이번 학습의 설정 파일이 없습니다.", code="TRAINING_CONFIG_NOT_FOUND")

        if not any(
            (run_dir / "nerfstudio_models").glob("step-*.ckpt")
        ):
            raise TrainingError("이번 학습의 체크포인트가 없습니다", code="TRAINING_CHECKPOINT_NOT_FOUND")
        if preserve and not (run_dir / "nerfstudio_models" / f"step-{max_iterations - 1:09d}.ckpt").is_file():
            experiment.event("artifact_storage", "incomplete", reason="final_checkpoint_missing")
        _run_nerfstudio(
            [
                exporter, "gaussian-splat",
                "--load-config", str(config),
                "--output-dir", str(export_dir),
                "--output-filename", "room.ply",
            ],
            "PLY 내보내기",
            timeout_seconds=1800,
            **command_options,
        )
        with observe(experiment, "gaussian_ply_validation"):
            _validate_gaussian_ply(export_dir / "room.ply")
        generate_scene_metadata(config, export_dir / "room.meta.json", ply_path=export_dir / "room.ply")
        if not preserve:
            export_dir.rename(output_dir)

    return output_dir / "room.ply"
