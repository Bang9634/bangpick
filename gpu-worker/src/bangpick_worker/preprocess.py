"""입력 영상을 프레임으로 추출하는 단계"""
# 일단 영상 추출 후 images 폴더에 저장되는 구조.
# 추후에 OCI 저장소에 바로 업로드하는 구조로 변경 필요

from contextlib import nullcontext
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


class PreprocessError(Exception):
    """영상 전처리 실패 사유와 오류 코드를 전달"""

    def __init__(
            self,
            message: str,
            *,
            code: str = "PREPROCESS_FAILED",
    ) -> None:
        super().__init__(message)
        self.code = code

def extract_frames(video_path: Path, output_dir: Path, *, fps: int = 6,
                   jpeg_quality: int = 2, experiment=None, preserve: bool = False) -> int:
    """영상에서 JPG를 추출 후, output_dir에 저장함"""

    if not video_path.is_file():
        raise PreprocessError("영상 파일이 없습니다", code="INPUT_VIDEO_NOT_FOUND")
    
    if fps <= 0 or not 2 <= jpeg_quality <= 31:
        raise PreprocessError("프레임 속도 또는 JPEG 품질이 유효하지 않습니다", code="INVALID_PREPROCESS_SETTINGS")
    
    if output_dir.exists():
        raise PreprocessError("프레임 출력 디렉터리가 이미 존재합니다", code="FRAME_OUTPUT_EXISTS")

    output_dir.parent.mkdir(parents=True, exist_ok=True)
    # 같은 작업 폴더에서 임시로 추출하고 성공한 이미지 디렉터리만 공개

    workspace = nullcontext() if preserve else TemporaryDirectory(prefix=".preprocess-", dir=output_dir.parent)
    with workspace as temporary:
        staged = output_dir if preserve else Path(temporary) / "images"
        staged.mkdir()

        command = [
            "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror",
            "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska",
            "-i", str(video_path.resolve()),
            "-map", "0:V:0", "-vf", f"fps={fps}", "-q:v", str(jpeg_quality),
        ]
        if experiment:
            command.extend(["-progress", "pipe:1", "-nostats"])
        command.append("frame_%06d.jpg")

        try:
            if experiment:
                experiment.command("ffmpeg", command, cwd=staged, timeout=1800)
            else:
                subprocess.run(command, cwd=staged, check=True, capture_output=True, timeout=1800)
        except FileNotFoundError:
            raise PreprocessError("FFmpeg가 설치되지 않았습니다", code="FFMPEG_NOT_FOUND") from None
        except subprocess.TimeoutExpired:
            raise PreprocessError("FFmpeg 프레임 추출이 시간 초과되었습니다", code="FRAME_EXTRACTION_TIMEOUT") from None
        except subprocess.CalledProcessError as error:
            stderr = error.stderr or b""
            lines = stderr.decode(errors="replace").strip().splitlines()
            detail = lines[-1] if lines else f"exit status {error.returncode}"
            raise PreprocessError(f"FFmpeg 프레임 추출 실패: {detail}", code="FRAME_EXTRACTION_FAILED") from None

        count = sum(1 for _ in staged.glob("frame_*.jpg"))
        if not count:
            raise PreprocessError("영상에서 추출된 JPG가 없습니다", code="NO_EXTRACTED_FRAMES")
        if not preserve:
            staged.rename(output_dir)
    return count
