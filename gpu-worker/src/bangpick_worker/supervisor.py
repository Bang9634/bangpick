"""Supervise a local child process and attempt to renew its backend lease."""

from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from .experiment import ATTEMPT_ENV, CONFIG_ENV, SETTINGS_ENV, observe
from .transfers import TransferError, Transfers

import os
import subprocess
import signal


HEARTBEAT_INTERVAL_SECONDS = 60


class ProcessStartError(TransferError):
    """The supervised command never started."""


def renew_lease(transfers: Transfers, job_id: str, lease: str) -> str:
    renewed = transfers.command(job_id, "heartbeat", {"leaseId": lease})
    expires_at = renewed.get("leaseExpiresAt")
    if not isinstance(expires_at, str):
        raise TransferError("Backend returned an invalid lease expiry")
    try:
        parsed = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
    except ValueError:
        raise TransferError("Backend returned an invalid lease expiry") from None
    if parsed.tzinfo is None:
        raise TransferError("Backend returned an invalid lease expiry")
    return expires_at


@contextmanager
def local_processing_slot(work_dir: Path):
    """잠금을 획득한 명령만 같은 호스트·작업 디렉터리에서 직렬화한다.

    단발 heartbeat 등 잠금을 사용하지 않는 호출과 전역 GPU 실행 수는 제한하지 않는다.
    """
    work_dir.mkdir(parents=True, exist_ok=True)
    with (work_dir / ".processing.lock").open("a+b") as lock_file:
        lock_file.seek(0, os.SEEK_END)
        if lock_file.tell() == 0:
            lock_file.write(b"0")
            lock_file.flush()
        lock_file.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise TransferError("Another job is already processing in this work directory") from None
        try:
            yield
        finally:
            lock_file.seek(0)
            if os.name == "nt":
                msvcrt.locking(lock_file.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def _stop_process(process: subprocess.Popen) -> None:
    """처리 명령과 하위 프로세스를 종료하고 직접 실행한 프로세스를 회수함."""

    if os.name == "nt":
        if process.poll() is not None:
            return

        # Windows에서는 해당 PID와 그 아래의 프로세스를 함께 종료함.
        result = subprocess.run(
            ["taskkill", "/PID", str(process.pid), "/T", "/F"],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=15,
            check=False,
        )

        if result.returncode != 0 and process.poll() is None:
            raise TransferError("처리 프로세스와 하위 프로세스를 종료하지 못했습니다")

        process.wait(timeout=5)
        return

    # 별도 세션으로 실행했으므로 그룹 ID는 처리 명령의 PID와 같음.
    process_group = process.pid

    try:
        os.killpg(process_group, signal.SIGTERM)
    except ProcessLookupError:
        pass

    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass

    # 부모가 먼저 종료됐어도 같은 그룹에 남은 하위 프로세스를 종료함.
    try:
        os.killpg(process_group, signal.SIGKILL)
    except ProcessLookupError:
        pass

    process.wait(timeout=5)


def _job_directory(job_id: str, work_dir: Path, command: list[str], heartbeat_interval: float) -> Path:
    if not command or heartbeat_interval <= 0:
        raise TransferError("Specify a processing command and a positive heartbeat interval")
    job_dir = work_dir / job_id
    if not job_dir.is_dir() or not any(
        (job_dir / f"source{extension}").is_file()
        and (job_dir / f"source{extension}").stat().st_size > 0
        for extension in (".mp4", ".mov", ".webm")
    ):
        raise TransferError("Download the job before running a processing command")
    return job_dir


def supervise(job_id: str, lease: str, work_dir: Path, command: list[str], transfers: Transfers,
              heartbeat_interval: float = HEARTBEAT_INTERVAL_SECONDS) -> int:
    _job_directory(job_id, work_dir, command, heartbeat_interval)
    with local_processing_slot(work_dir):
        return supervise_in_slot(job_id, lease, work_dir, command, transfers, heartbeat_interval)


def supervise_in_slot(job_id: str, lease: str, work_dir: Path, command: list[str], transfers: Transfers,
                      heartbeat_interval: float = HEARTBEAT_INTERVAL_SECONDS, *,
                      input_video: Path | None = None, output_ply: Path | None = None,
                      experiment=None, child_environment: dict | None = None) -> int:
    """호출자가 local_processing_slot을 보유한 상태에서 명령과 heartbeat를 감시한다.

    실행 중 오류가 나면 직접 실행한 자식 프로세스의 종료를 요청한다.
    그 프로세스가 만든 다른 프로세스의 종료는 보장하지 않는다.
    """
    job_dir = _job_directory(job_id, work_dir, command, heartbeat_interval)
    if (input_video is None) != (output_ply is None):
        raise TransferError("Specify both processing input and output paths")
    if output_ply is not None:
        output_ply.parent.mkdir(parents=True, exist_ok=True)
        if output_ply.exists():
            raise TransferError("The output path already contains a result for this attempt")

    # 시작 전 갱신이 거부되면 처리 명령을 실행하지 않는다.
    with observe(experiment, "heartbeat"):
        renew_lease(transfers, job_id, lease)
    environment = os.environ.copy()
    for key in ("BANGPICK_MEDIA_WORKER_TOKEN", CONFIG_ENV, ATTEMPT_ENV, SETTINGS_ENV):
        environment.pop(key, None)
    if child_environment:
        environment.update({key: child_environment[key] for key in (ATTEMPT_ENV, SETTINGS_ENV)
                            if key in child_environment})
    if input_video is not None:
        environment["BANGPICK_INPUT_VIDEO"] = str(input_video.resolve())
        environment["BANGPICK_OUTPUT_PLY"] = str(output_ply.resolve())
    try:
        process_options = {}
        if os.name == "nt":
            process_options["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
        else:
            process_options["start_new_session"] = True
        process = subprocess.Popen(command, cwd=job_dir, env=environment, **process_options)
    except OSError:
        raise ProcessStartError("Could not start the processing command") from None
    try:
        while True:
            try:
                result = process.wait(timeout=heartbeat_interval)
                break
            except subprocess.TimeoutExpired:
                if process.poll() is not None:
                    result = process.returncode
                    break
                with observe(experiment, "heartbeat"):
                    renew_lease(transfers, job_id, lease)
    except BaseException:
        _stop_process(process)
        raise
    _stop_process(process)
    return result
