"""입력 영상을 프레임으로 추출하는 단계"""
# 일단 영상 추출 후 images 폴더에 저장되는 구조.
# 추후에 OCI 저장소에 바로 업로드하는 구조로 변경 필요

from contextlib import nullcontext
import math
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory, TemporaryFile
import time

import cv2
import numpy as np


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

def _check_ffmpeg_version() -> None:
    """필터 파일 읽기 문법을 지원하는 FFmpeg 7.0 이상인지 확인함."""
    try:
        result = subprocess.run(
            ["ffmpeg", "-version"],
            check=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            stdin=subprocess.DEVNULL,
            timeout=10,
        )
    except FileNotFoundError:
        raise PreprocessError(
            "FFmpeg가 설치되지 않았습니다",
            code="FFMPEG_NOT_FOUND",
        ) from None
    except subprocess.TimeoutExpired:
        raise PreprocessError(
            "FFmpeg 버전 확인이 시간 초과되었습니다",
            code="FRAME_EXTRACTION_TIMEOUT",
        ) from None
    except subprocess.CalledProcessError:
        raise PreprocessError(
            "FFmpeg 버전을 확인하지 못했습니다",
            code="FRAME_EXTRACTION_FAILED",
        ) from None

    version = re.search(
        r"^ffmpeg version n?(\d+)\.(\d+)(?=[.\s-]|$)",
        result.stdout,
        flags=re.MULTILINE,
    )
    if version is None:
        raise PreprocessError(
            "FFmpeg 버전을 판별할 수 없습니다. 버전이 명시된 FFmpeg 7.0 이상을 사용하세요",
            code="INVALID_PREPROCESS_SETTINGS",
        )
    if int(version.group(1)) < 7:
        raise PreprocessError(
            f"동적 추출에는 FFmpeg 7.0 이상이 필요합니다 "
            f"(현재 {version.group(1)}.{version.group(2)})",
            code="INVALID_PREPROCESS_SETTINGS",
        )

def _analyze_motion(video_path: Path, work_dir: Path, *, timeout_seconds: float = 1800) -> list[tuple[int, float, float]]:
    """영상에서 움직임을 분석하고, 각 프레임의 움직임 크기를 반환함."""
    if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
        raise PreprocessError("분석 제한 시간은 양수여야 합니다", code="INVALID_PREPROCESS_SETTINGS")

    deadline = time.monotonic() + timeout_seconds

    video_filter = (
        "scale=w='if(gte(iw,ih),320,-2)'"
        ":h='if(gte(iw,ih),-2,320)',"
        "format=gray,showinfo"
    )

    command = [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-loglevel", "info",
        "-xerror",
        "-protocol_whitelist", "file",
        "-format_whitelist", "mov,matroska",
        "-i", str(video_path.resolve()),
        "-map", "0:V:0",
        "-vf", video_filter,
        "-fps_mode", "passthrough",
        "-f", "rawvideo",
        "-pix_fmt", "gray",
        "pipe:1",
    ]

    with (
        TemporaryFile(dir=work_dir) as pixels,
        TemporaryFile(dir=work_dir) as log,
    ):
        try:
            subprocess.run(
                command,
                stdout=pixels,
                stderr=log,
                stdin=subprocess.DEVNULL,
                check=True,
                timeout=timeout_seconds,
            )
        except FileNotFoundError:
            raise PreprocessError(
                "FFmpeg가 설치되지 않았습니다",
                code="FFMPEG_NOT_FOUND",
            ) from None
        except subprocess.TimeoutExpired:
            raise PreprocessError(
                "영상 움직임 분석이 시간 초과되었습니다",
                code="FRAME_EXTRACTION_TIMEOUT",
            ) from None
        except subprocess.CalledProcessError as error:
            log.seek(0)
            lines = log.read().decode(
                "utf-8",
                errors="replace",
            ).strip().splitlines()

            detail = lines[-1] if lines else f"exit status {error.returncode}"

            raise PreprocessError(
                f"분석용 프레임 추출 실패: {detail}",
                code="FRAME_EXTRACTION_FAILED",
            ) from None

        log.seek(0)
        pattern = re.compile(
            rb"\bn:\s*(\d+).*?\bpts_time:([+\-\d.eE]+)"
            rb".*?\bs:(\d+)x(\d+)"
        )
        frame_info = pattern.findall(log.read())

        if not frame_info:
            raise PreprocessError(
                "분석할 프레임이 없습니다",
                code="NO_EXTRACTED_FRAMES",
            )

        pixels.seek(0)
        result = []
        previous_gray = None
        previous_shape = None

        for number, pts, width, height in frame_info:
            if time.monotonic() >= deadline:
                raise PreprocessError(
                    "영상 움직임 분석이 시간 초과되었습니다",
                    code="FRAME_EXTRACTION_TIMEOUT",
                )

            frame_index = int(number)
            timestamp = float(pts)
            shape = (int(height), int(width))
            frame_bytes = shape[0] * shape[1]

            if frame_index != len(result) or not math.isfinite(timestamp):
                raise PreprocessError("원본 프레임 정보를 읽을 수 없습니다")

            if previous_shape is not None and shape != previous_shape:
                raise PreprocessError("분석 도중 영상 크기가 변경되었습니다")

            raw = pixels.read(frame_bytes)

            if len(raw) != frame_bytes:
                raise PreprocessError("분석용 프레임 데이터가 불완전합니다")

            gray = np.frombuffer(
                raw,
                dtype=np.uint8,
            ).reshape(shape)

            movement = 0.0

            if previous_gray is not None:
                if timestamp < result[-1][1]:
                    raise PreprocessError("프레임 시각의 순서가 올바르지 않습니다")

                try:
                    flow = cv2.calcOpticalFlowFarneback(
                        previous_gray,
                        gray,
                        None,
                        pyr_scale=0.5,
                        levels=3,
                        winsize=15,
                        iterations=3,
                        poly_n=5,
                        poly_sigma=1.2,
                        flags=0,
                    )

                    movement = float(
                        np.median(np.linalg.norm(flow, axis=2))
                    )
                except cv2.error:
                    raise PreprocessError(
                        "프레임 사이의 움직임을 계산하지 못했습니다"
                    ) from None

                if not math.isfinite(movement):
                    raise PreprocessError("움직임 계산 결과가 올바르지 않습니다")

            result.append((frame_index, timestamp, movement))
            previous_gray = gray
            previous_shape = shape

        if pixels.read(1):
            raise PreprocessError("프레임 목록과 분석 데이터가 일치하지 않습니다")

    return result

def _select_motion_frames(
    frames: list[tuple[int, float, float]],
    movement_threshold: float,
    *,
    min_interval: float = 0.05,
    max_interval: float = 0.5,
) -> list[int]:
    """움직임을 누적해 JPG로 저장할 원본 프레임 번호를 선택함."""
    if not math.isfinite(movement_threshold) or movement_threshold <= 0:
        raise PreprocessError(
            "움직임 기준은 양수여야 합니다",
            code="INVALID_PREPROCESS_SETTINGS",
        )

    if (
        not math.isfinite(min_interval)
        or not math.isfinite(max_interval)
        or not 0 <= min_interval <= max_interval
        or max_interval <= 0
    ):
        raise PreprocessError(
            "프레임 선택 간격이 올바르지 않습니다",
            code="INVALID_PREPROCESS_SETTINGS",
        )

    if not frames:
        return []

    # 첫 프레임을 선택하고, 이후 움직임을 누적함.
    selected = [frames[0][0]]
    last_selected_time = frames[0][1]
    accumulated_movement = 0.0

    for frame_index, timestamp, movement in frames[1:]:
        accumulated_movement += movement
        elapsed = timestamp - last_selected_time
        enough_movement = accumulated_movement >= movement_threshold
        enough_time = elapsed + 1e-9 >= min_interval
        interval_limit_reached = elapsed + 1e-9 >= max_interval

        if (enough_movement and enough_time) or interval_limit_reached:
            selected.append(frame_index)
            last_selected_time = timestamp
            accumulated_movement = 0.0

    last_frame_index = frames[-1][0]
    if selected[-1] != last_frame_index:
        selected.append(last_frame_index)

    return selected

def _fit_motion_threshold(
        frames: list[tuple[int, float, float]],
        target_count: int,
        *,
        min_interval: float = 0.05,
        max_interval: float = 0.5,
    ) -> tuple[float, list[int]]:
    """움직임 기준을 조정해 target_count에 맞는 프레임 번호를 선택함."""

    if type(target_count) is not int or  target_count < 2:
        raise PreprocessError(
            "목표 사진 수는 2 이상의 정수여야 합니다.", code="INVALID_PREPROCESS_SETTINGS")
    if not frames:
        raise PreprocessError("분석할 프레임이 없습니다", code="NO_EXTRACTED_FRAMES")

    lower = 1e-9
    upper = sum(movement for _, _, movement in frames) + 1.0

    best_threshold = upper
    best_selected = _select_motion_frames(frames, best_threshold, min_interval=min_interval, max_interval=max_interval)
    best_difference = abs(len(best_selected) - target_count)

    for _ in range(42):
        threshold = (lower + upper) / 2
        selected = _select_motion_frames(frames, threshold, min_interval=min_interval, max_interval=max_interval)
        difference = abs(len(selected) - target_count)

        if (
            difference < best_difference
            or (
                difference == best_difference
                and threshold > best_threshold
            )
        ):
            best_threshold = threshold
            best_selected = selected
            best_difference = difference

        if len(selected) > target_count:
            lower = threshold
        else:
            upper = threshold
    return best_threshold, best_selected

def extract_frames(video_path: Path, output_dir: Path, *, fps: int = 9) -> int:
    """움직임에 따라 프레임을 선택해 원본 해상도 JPG로 저장함."""
    if not video_path.is_file():
        raise PreprocessError("영상 파일이 없습니다", code="INPUT_VIDEO_NOT_FOUND")

    if type(fps) is not int or fps <= 0:
        raise PreprocessError(
            "목표 사진 수 계산에 쓰는 fps는 양의 정수여야 합니다",
            code="INVALID_PREPROCESS_SETTINGS",
        )

    if output_dir.exists():
        raise PreprocessError(
            "프레임 출력 디렉터리가 이미 존재합니다",
            code="FRAME_OUTPUT_EXISTS",
        )

    deadline = time.monotonic() + 1800
    _check_ffmpeg_version()

    try:
        output_dir.parent.mkdir(parents=True, exist_ok=True)

        with TemporaryDirectory(
            prefix=".preprocess-",
            dir=output_dir.parent,
        ) as temporary:
            work_dir = Path(temporary)
            staged = work_dir / "images"
            staged.mkdir()
            remaining = deadline - time.monotonic()

            if remaining <= 0:
                raise PreprocessError(
                    "영상 프레임 추출이 시간 초과되었습니다",
                    code="FRAME_EXTRACTION_TIMEOUT",
                )

            frames = _analyze_motion(
                video_path,
                work_dir,
                timeout_seconds=remaining,
            )
            if len(frames) == 1:
                selected = [frames[0][0]]
            else:
                duration = frames[-1][1] - frames[0][1]
                target_count = min(len(frames), max(2, math.ceil(duration * fps)))
                _, selected = _fit_motion_threshold(frames, target_count)

            # 수식이 한쪽으로 길어져 FFmpeg의 파싱 한도를 넘지 않도록 묶음.
            expressions = [f"eq(n,{frame_index})" for frame_index in selected]
            while len(expressions) > 1:
                expressions = [
                    "(" + "+".join(expressions[index:index + 2]) + ")"
                    for index in range(0, len(expressions), 2)
                ]

            filter_path = work_dir / "selection.filter"
            filter_path.write_text(
                f"select='{expressions[0]}'",
                encoding="ascii",
            )

            command = [
                "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error",
                "-xerror", "-protocol_whitelist", "file",
                "-format_whitelist", "mov,matroska",
                "-i", str(video_path.resolve()),
                "-map", "0:V:0",
                "-/filter:v", str(filter_path.resolve()),
                "-fps_mode", "vfr",
                "-q:v", "2", "frame_%06d.jpg",
            ]

            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise PreprocessError(
                    "영상 프레임 추출이 시간 초과되었습니다",
                    code="FRAME_EXTRACTION_TIMEOUT",
                )

            try:
                subprocess.run(
                    command,
                    cwd=staged,
                    check=True,
                    capture_output=True,
                    timeout=remaining,
                )
            except FileNotFoundError:
                raise PreprocessError(
                    "FFmpeg가 설치되지 않았습니다",
                    code="FFMPEG_NOT_FOUND",
                ) from None
            except subprocess.TimeoutExpired:
                raise PreprocessError(
                    "FFmpeg 프레임 추출이 시간 초과되었습니다",
                    code="FRAME_EXTRACTION_TIMEOUT",
                ) from None
            except subprocess.CalledProcessError as error:
                stderr = error.stderr or b""
                lines = stderr.decode("utf-8", errors="replace").strip().splitlines()
                detail = lines[-1] if lines else f"exit status {error.returncode}"
                raise PreprocessError(
                    f"FFmpeg 프레임 추출 실패: {detail}",
                    code="FRAME_EXTRACTION_FAILED",
                ) from None

            count = sum(1 for _ in staged.glob("frame_*.jpg"))
            if not count:
                raise PreprocessError(
                    "영상에서 추출된 JPG가 없습니다",
                    code="NO_EXTRACTED_FRAMES",
                )
            if count != len(selected):
                raise PreprocessError(
                    f"선택한 프레임 {len(selected)}장 중 JPG {count}장만 생성되었습니다",
                    code="FRAME_EXTRACTION_FAILED",
                )

            staged.rename(output_dir)

    except OSError:
        raise PreprocessError(
            "전처리 작업 파일을 읽거나 저장하지 못했습니다"
        ) from None

    return count


def extract_fixed_frames(video_path: Path, output_dir: Path, *, fps: int = 6,
                         jpeg_quality: int = 2, experiment=None, preserve: bool = False) -> int:
    """기준 실험에 사용할 고정 FPS JPG를 추출합니다."""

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
