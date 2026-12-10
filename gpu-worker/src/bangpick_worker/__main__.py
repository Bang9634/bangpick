"""Transfer media and process queued jobs with a local command."""

import argparse
from contextlib import contextmanager
from dataclasses import asdict
from enum import Enum
import os
import json
from pathlib import Path
import re
import shutil
import signal
import sys
from tempfile import NamedTemporaryFile
import time
from uuid import UUID

from .transfers import CHUNK_SIZE, PermanentTransferError, TransferError, Transfers
from .supervisor import ProcessStartError, local_processing_slot, renew_lease, supervise, supervise_in_slot
from .scene_metadata import SceneMetadataError, check_scene_metadata_environment, metadata_python
from .preprocess import PreprocessError, extract_fixed_frames, extract_frames
from .colmap_poses import ColmapError, InsufficientRegisteredImagesError ,estimate_camera_poses
from .train_3dgs import TrainingError, train_3dgs
from .collision_mesh import CollisionMeshError, generate_collision_mesh, resolve_collision_tools
from .experiment import ATTEMPT_ENV, CONFIG_ENV, SETTINGS_ENV, Experiment, link_or_copy, observe
from .experiment_config import ExperimentConfigError, ExperimentSettings, processor_matching, resolve_matching
from .experiment_evidence import SHA256_PATTERN, collect, record_environment, verify
from .profiling import profile

class ProcessNextResult(Enum):
    NO_JOB = "no_job"
    COMPLETED = "completed"


class ReportedJobFailure(TransferError):
    """The backend confirmed QUEUED or FAILED for this attempt.

    This does not prove that a processor's detached descendants have stopped.
    """

    def __init__(self, job_id: str, status: str, message: str):
        self.job_id = job_id
        self.status = status
        super().__init__(message)


class TerminationRequested(KeyboardInterrupt):
    """The long-running loop received SIGTERM."""


def save_lease(path: Path, lease: str) -> None:
    with NamedTemporaryFile(mode="w", encoding="ascii", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        file.write(lease)
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def report_input_failure(transfers: Transfers, job_id: str, lease: str, retryable: bool) -> str:
    return report_failure(transfers, job_id, lease, "input-failed", retryable)


def report_failure(transfers: Transfers, job_id: str, lease: str, action: str, retryable: bool, *, failure: dict[str, str | int] | None = None,) -> str:
    payload = {"leaseId": lease, "retryable": retryable}

    if failure is not None:
        for key in (
            "code",
            "matching",
            "registeredImages",
            "totalImages",
        ):
            if key in failure:
                payload[key] = failure[key]
    try:
        result = transfers.command(job_id, action, payload)
    except TransferError:
        raise TransferError("The backend did not confirm the failure; keep the lease file") from None
    status = result.get("status")
    if status not in {"QUEUED", "FAILED"}:
        raise TransferError("Backend returned an invalid failure status; keep the lease file")
    stage = "input" if action == "input-failed" else "processing"
    print(f"Job {job_id} is {status} after {stage} failure")
    return status


def download_assigned(job_id: str, lease: str | None, directory: Path, transfers: Transfers,
                      report_failure_on_error: bool) -> tuple[str, Path]:
    lease_file = directory / "lease"
    try:
        claim = transfers.command(job_id, "claim", {"leaseId": lease})
        claimed_lease = str(UUID(claim["leaseId"]))
        if report_failure_on_error and claimed_lease != lease:
            raise PermanentTransferError("Backend returned a different lease for the queued job")
        lease = claimed_lease
        extension = claim["extension"]
        if extension not in {".mp4", ".mov", ".webm"}:
            raise PermanentTransferError("Backend returned an unsupported video extension")
        directory.mkdir(parents=True, exist_ok=True)
        # 수동 다운로드는 저장한 점유 ID로 재시도한다. 자동 점유는 실패 보고가
        # 확인되지 않았을 때 이 ID로 백엔드 상태를 확인한다.
        save_lease(lease_file, lease)
        target = directory / ("source" + extension)
        transfers.download(claim["transfer"], target)
    except (TransferError, OSError, ValueError, TypeError, AttributeError, KeyError) as error:
        if report_failure_on_error:
            retryable = isinstance(error, (TransferError, OSError)) and not isinstance(error, PermanentTransferError)
            status = report_input_failure(transfers, job_id, lease, retryable)
            message = str(error) if isinstance(error, TransferError) else "Input file access or transfer failed"
            raise ReportedJobFailure(job_id, status, message) from error
        raise
    print(f"Source saved to {target}")
    return lease, target


def download_next_job(work_dir: Path, transfers: Transfers, *, open_experiment=None) -> tuple[str, str, Path, str] | None:
    work_dir.mkdir(parents=True, exist_ok=True)
    claim_started = time.monotonic()
    next_job = transfers.claim_next()
    if next_job is None:
        print("No queued job")
        return None
    job_id = str(UUID(next_job["jobId"]))
    lease = str(UUID(next_job["leaseId"]))
    experiment = open_experiment(job_id, next_job, time.monotonic() - claim_started) if open_experiment else None
    directory = work_dir / job_id
    try:
        directory.mkdir(parents=True, exist_ok=True)
        # 점유 응답 직후 기록한다. 기록할 수 없다면 메모리의 점유 ID로 실패를 보고한다.
        save_lease(directory / "lease", lease)
    except OSError as error:
        try:
            status = report_input_failure(transfers, job_id, lease, True)
        except TransferError:
            raise TransferError(f"Could not save the lease for job {job_id}; input failure was not confirmed") from None
        raise ReportedJobFailure(job_id, status, f"Could not save the lease for job {job_id}") from error
    print(f"Claimed job {job_id}")
    with observe(experiment, "input_download"):
        lease, source = download_assigned(job_id, lease, directory, transfers, True)
    matching = next_job.get("matching", "exhaustive")
    return job_id, lease, source, matching


def validate_ply(ply: Path) -> int:
    """존재·확장자·크기·첫 줄만 검사한다. Gaussian 속성과 웹 호환성은 검증하지 않는다."""
    if ply.suffix.lower() != ".ply" or not ply.is_file():
        raise TransferError("The result must be a PLY file")
    size = ply.stat().st_size
    if not 0 < size <= 256 * CHUNK_SIZE:
        raise TransferError("The PLY is empty or exceeds the size limit")
    with ply.open("rb") as file:
        if file.readline(8).strip() != b"ply":
            raise TransferError("The result must be a PLY file")
    return size


def upload_ply(job_id: str, lease: str, ply: Path, transfers: Transfers) -> None:
    grant = transfers.command(job_id, "result-upload", {
        "leaseId": lease, "sizeBytes": validate_ply(ply),
    })
    transfers.upload(grant, ply)


def upload_collision(job_id: str, lease: str, collision: Path, transfers: Transfers) -> None:
    if not collision.is_file():
        raise TransferError("업로드할 충돌 GLB 파일을 찾을 수 없습니다")

    size = collision.stat().st_size
    if not 0 < size <= 64 * CHUNK_SIZE:
        raise TransferError("충돌 GLB가 비어 있거나 업로드 상한 초과합니다")    
    grant = transfers.command(
        job_id,
        "collision-upload",
        {
            "leaseId": lease,
            "sizeBytes": size,
        },
    )
    transfers.upload(grant, collision)


def upload_metadata(job_id: str, lease: str, metadata: Path, transfers: Transfers) -> None:
    if not metadata.is_file():
        raise TransferError("업로드할 메타데이터 파일을 찾을 수 없습니다")

    size = metadata.stat().st_size
    if not 0 < size <= 64 * 1024:
        raise TransferError("메타데이터가 비어 있거나 업로드 상한을 초과합니다")

    grant = transfers.command(
        job_id,
        "metadata-upload",
        {
            "leaseId": lease,
            "sizeBytes": size,
        },
    )
    transfers.upload(grant, metadata)


def complete_result(job_id: str, lease: str, transfers: Transfers) -> None:
    completed = transfers.command(job_id, "result-complete", {"leaseId": lease})
    if completed.get("status") != "RESULT_READY":
        raise TransferError("The backend did not confirm the result")
    print(f"Result recorded for job {job_id}")


def build_3d_scene(input_video: Path, output_ply: Path, *, matching: str = "exhaustive") -> Path:
    """영상에서 프레임을 추출하고 COLMAP 카메라 추정과 3DGS 학습을 거쳐 PLY 경로를 반환함."""

    if output_ply.exists():
        raise FileExistsError(f"PLY 출력 파일이 이미 존재합니다: {output_ply}")
    
    attempt_dir = output_ply.parent
    images_dir = attempt_dir / "images"
    colmap_dir = attempt_dir / "colmap"
    training_dir = attempt_dir / "3dgs"

    extract_frames(input_video, images_dir)
    model_dir = estimate_camera_poses(images_dir, colmap_dir, matching=matching)
    generated_ply = train_3dgs(images_dir, model_dir, training_dir)

    generated_metadata = generated_ply.with_name("room.meta.json")
    output_metadata = output_ply.with_name("room.meta.json")

    generated_metadata.rename(output_metadata)
    return generated_ply.rename(output_ply)


def build_experiment_scene(input_video, output_ply, matching, settings, experiment):
    if output_ply.exists():
        raise FileExistsError("The result already exists for this attempt")
    preserve = experiment is not None and experiment.artifacts_enabled()
    directory = experiment.directory if preserve else output_ply.parent
    images_dir = directory / "images"
    with observe(experiment, "reconstruction"):
        if experiment:
            try:
                with experiment.stage("runtime_inventory"):
                    record_environment(experiment)
            except (OSError, ValueError):
                experiment.event("runtime_inventory", "unavailable")
        with profile(experiment):
            extract_fixed_frames(input_video, images_dir, fps=settings.fps, jpeg_quality=settings.jpeg_quality,
                                 experiment=experiment, preserve=preserve)
            model_dir = estimate_camera_poses(images_dir, directory / "colmap", matching=matching,
                                              single_camera=settings.single_camera, settings=settings,
                                              experiment=experiment, preserve=preserve)
            generated = train_3dgs(images_dir, model_dir, directory / ("export" if preserve else "3dgs"),
                                    max_iterations=settings.max_iterations, settings=settings,
                                    experiment=experiment, preserve=preserve)
        with observe(experiment, "result_publication"):
            generated_metadata = generated.with_name("room.meta.json")
            output_metadata = output_ply.with_name("room.meta.json")
            
            if preserve:
                output_ply.parent.mkdir(parents=True, exist_ok=True)
                link_or_copy(generated_metadata, output_metadata)
                link_or_copy(generated, output_ply)
            else:
                generated_metadata.rename(output_metadata)
                generated.rename(output_ply)
    return output_ply


def read_processing_failure(path: Path) -> dict[str, str | int] | None:
    """실패 파일을 검사하고 보고에 필요한 값만 반환."""
    try:
        failure = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None

    if not isinstance(failure, dict):
        return None

    code = failure.get("code")

    if not isinstance(code, str) or not code or len(code) > 64:
        return None

    if code != "INSUFFICIENT_REGISTERED_IMAGES":
        return {"code": code}

    matching = failure.get("matching")
    registered = failure.get("registeredImages")
    total = failure.get("totalImages")

    if matching not in ("sequential", "exhaustive"):
        return None
    if type(registered) is not int or type(total) is not int:
        return None
    if total <= 0 or not 0 <= registered <= total:
        return None

    return {
        "code": code,
        "matching": matching,
        "registeredImages": registered,
        "totalImages": total,
    }

def process_next(args: argparse.Namespace, transfers: Transfers) -> ProcessNextResult:
    """잠금을 점유 전부터 완료 보고까지 유지하며 작업 한 건을 처리한다.

    점유 ID를 받은 뒤 입력 저장·다운로드 실패는 input-failed로, 처리 명령의
    시작 실패·비정상 종료·PLY 검사 실패는 processing-failed로 보고한다.
    대기 작업 없음·완료는 반환하고, 실패 보고가 확인되면 ReportedJobFailure를 낸다.
    heartbeat나 결과 업로드·완료 확인이 불확실하면 자동 재대기시키지 않는다.
    """
    if not args.processor:
        raise TransferError("Specify a processing command before claiming a job")
    settings = getattr(args, "experiment_settings", None)
    experiment = None
    matching = None
    selected = False

    def open_experiment(job_id, claim, claim_seconds):
        nonlocal experiment, matching, selected
        selected = settings.job_id is None or settings.job_id == job_id
        if not selected:
            return None
        try:
            matching = resolve_matching("matching" in claim, claim.get("matching"),
                                        processor_matching(args.processor), settings.matching)
        except ExperimentConfigError:
            matching = {"backend_present": "matching" in claim, "invalid": True}
        experiment = Experiment.start(settings, job_id, matching, queued=True)
        if experiment:
            experiment.event("job_claim", "succeeded", seconds=round(claim_seconds, 6))
        return experiment

    with local_processing_slot(args.work_dir):
        service_status = "unconfirmed"
        worker_status = "stopped"
        try:
            observation = {"open_experiment": open_experiment} if settings else {}
            claimed = download_next_job(args.work_dir, transfers, **observation)
            if claimed is None:
                return ProcessNextResult.NO_JOB
            job_id, lease, source, default_matching = claimed
            result = _process_claim(args, transfers, job_id, lease, source, default_matching,
                                    settings if selected else None, experiment, matching)
            service_status = "RESULT_READY"
            worker_status = "completed"
            return result
        except ReportedJobFailure as error:
            service_status = error.status
            worker_status = "failure_reported"
            raise
        except KeyboardInterrupt:
            worker_status = "interrupted"
            raise
        finally:
            if experiment:
                experiment.finish(service_status=service_status, worker_status=worker_status)


def _process_claim(args, transfers, job_id, lease, source, matching, settings, experiment, selection):
    output = args.work_dir / job_id / "attempts" / lease / "room.ply"
    try:
        if matching not in ("sequential", "exhaustive"):
            raise ProcessStartError("COLMAP matching must be sequential or exhaustive")
        if settings and selection.get("invalid"):
            raise ProcessStartError("COLMAP matching must be sequential or exhaustive")
        if settings:
            matching = selection["effective"]

        command = [matching if argument == "{matching}" else argument
                   for argument in args.processor]
        experiment_options = {}
        processing_source = source
        if settings:
            # argparse uses the last occurrence. The backend can override an explicit child CLI setting.
            command = [f"--matching={matching}" if arg == "--matching={matching}" else arg for arg in command]
            command.extend(["--matching", matching])
            child_environment = {SETTINGS_ENV: json.dumps(asdict(settings))}
            if experiment:
                child_environment[ATTEMPT_ENV] = str(experiment.directory)
                processing_source = experiment.snapshot_input(source)
            experiment_options = {"experiment": experiment, "child_environment": child_environment}

        result = supervise_in_slot(job_id, lease, args.work_dir, command, transfers,
                                   input_video=processing_source, output_ply=output, **experiment_options)
    except ProcessStartError as error:
        with observe(experiment, "failure_report"):
            status = report_failure(transfers, job_id, lease, "processing-failed", retryable=False)
        raise ReportedJobFailure(job_id, status, str(error)) from error
    if result != 0:
        failure = read_processing_failure(output.parent / "failure.json")

        if failure is None:
            message = f"Processing command exited with code {result}"

        elif failure["code"] == "INSUFFICIENT_REGISTERED_IMAGES":
            message = (
                f"COLMAP {failure['matching']}: "
                f"{failure['totalImages']}장 중 "
                f"{failure['registeredImages']}장 등록으로 학습 중단"
            )
        else:
            message = f"Processing failed: {failure['code']}"
        with observe(experiment, "failure_report", code=failure["code"] if failure else None):
            status = report_failure(transfers, job_id, lease, "processing-failed", retryable=False, failure=failure)
        raise ReportedJobFailure(job_id, status, message)
    try:
        with observe(experiment, "service_ply_validation"):
            validate_ply(output)
    except (TransferError, OSError) as error:
        with observe(experiment, "failure_report"):
            status = report_failure(transfers, job_id, lease, "processing-failed", retryable=False)
        message = str(error) if isinstance(error, TransferError) else "Could not read the PLY result"
        raise ReportedJobFailure(job_id, status, message) from error

    collision = output.parent / "collision" / "room.collision.glb"
    metadata = output.with_name("room.meta.json")
    builtin_processor = "build-3d-scene" in args.processor
    try:
        with observe(experiment, "result_upload"):
            upload_ply(job_id, lease, output, transfers)
            
            if builtin_processor or collision.exists():
                upload_collision(job_id, lease, collision, transfers)
            if builtin_processor or metadata.exists():
                upload_metadata(job_id, lease, metadata, transfers)

    except (TransferError, OSError):
        raise TransferError(f"Result upload for job {job_id} was not confirmed; retry upload using {output}") from None
    try:
        with observe(experiment, "result_complete"):
            complete_result(job_id, lease, transfers)
    except TransferError:
        raise TransferError(f"Completion for job {job_id} was not confirmed; retry complete") from None
    return ProcessNextResult.COMPLETED


@contextmanager
def interrupt_on_sigterm():
    def stop_on_sigterm(_signum, _frame):
        raise TerminationRequested

    previous_handler = signal.signal(signal.SIGTERM, stop_on_sigterm)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM, previous_handler)


def work_loop(args: argparse.Namespace, transfers: Transfers) -> None:
    """Poll for jobs; stop if the current attempt's backend state is uncertain.

    A reported failure permits another claim only when the processor command
    has also stopped its own GPU descendants before exiting.
    """
    with interrupt_on_sigterm():
        while True:
            try:
                result = process_next(args, transfers)
            except ReportedJobFailure as error:
                print(f"Job {error.job_id} is {error.status}: {error}", file=sys.stderr)
                continue
            if result == ProcessNextResult.NO_JOB:
                time.sleep(5)
            elif result != ProcessNextResult.COMPLETED:
                raise TransferError("Processing returned an unknown result; stopping the worker")


def run(args: argparse.Namespace, transfers: Transfers) -> None:
    if args.action == "process-next":
        if getattr(args, "experiment_settings", None):
            with interrupt_on_sigterm():
                process_next(args, transfers)
        else:
            process_next(args, transfers)
        return
    if args.action == "work-loop":
        work_loop(args, transfers)
        return
    if args.action == "download-next":
        with local_processing_slot(args.work_dir):
            download_next_job(args.work_dir, transfers)
        return

    job_id = str(args.job_id)
    directory = args.work_dir / job_id
    lease_file = directory / "lease"
    # A manual retry can explicitly start a new attempt even when an old lease file remains.
    new_lease = args.action == "download" and getattr(args, "new_lease", False)
    lease = (str(UUID(lease_file.read_text(encoding="ascii").strip()))
             if lease_file.exists() and not new_lease else None)
    if args.action == "download":
        with local_processing_slot(args.work_dir):
            download_assigned(job_id, lease, directory, transfers, False)
        return
    if not lease:
        raise TransferError("Run download for this job first")
    if args.action == "heartbeat":
        expires_at = renew_lease(transfers, job_id, lease)
        print(f"Lease for job {job_id} is valid until {expires_at}")
        return
    if args.action == "run-process":
        try:
            result = supervise(job_id, lease, args.work_dir, args.processor, transfers)
        except ProcessStartError:
            report_failure(transfers, job_id, lease, "processing-failed", retryable=False)
            raise
        if result != 0:
            report_failure(transfers, job_id, lease, "processing-failed", retryable=False)
            raise TransferError(f"Processing command exited with code {result}")
        print(f"Processing command finished for job {job_id}; upload the result separately")
        return
    if args.action == "processing-failed":
        with local_processing_slot(args.work_dir):
            report_failure(transfers, job_id, lease, "processing-failed", retryable=False)
        return
    with local_processing_slot(args.work_dir):
        if args.action == "upload":
            collision = getattr(args, "collision", None)
            if collision is None:
                candidate = (args.ply.parent / "collision" / "room.collision.glb")
                if candidate.exists():
                    collision = candidate
            
            metadata = args.ply.with_name("room.meta.json")
            upload_ply(job_id, lease, args.ply, transfers)
            if collision is not None:
                upload_collision(job_id, lease, collision, transfers)
            if metadata.exists():
                upload_metadata(job_id, lease, metadata, transfers)
        # 파일 업로드 후 완료 보고가 실패하면 complete 명령으로 이 요청만 재시도한다.
        complete_result(job_id, lease, transfers)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action, help_text in {
        "download-next": "Claim the next queued job and download its source video",
        "process-next": "Claim, process and upload one queued job",
        "work-loop": "Continuously claim and process queued jobs",
        "download": "Claim the job and download its source video",
        "heartbeat": "Renew the current lease for a job once",
        "run-process": "Run one local command with automatic heartbeats",
        "processing-failed": "Report a stopped processing attempt without rerunning it",
        "upload": "Upload a local PLY and report completion",
        "complete": "Retry the completion report after an upload succeeded",
    }.items():
        command = commands.add_parser(action, help=help_text)
        if action not in {"download-next", "process-next", "work-loop"}:
            command.add_argument("job_id", type=UUID)
        command.add_argument("--work-dir", required=True, type=Path)
        if action == "upload":
            command.add_argument("ply", type=Path)
            command.add_argument("--collision", type=Path, help="Collision GLB to upload with the PLY")
        if action == "download":
            command.add_argument("--new-lease", action="store_true",
                                 help="Claim a queued job again and replace the saved lease")
        if action in {"run-process", "process-next", "work-loop"}:
            command.epilog = "Put -- before the local processing command."
        if action in {"process-next", "work-loop"}:
            command.add_argument("--experiment-config", type=Path)
    scene_command = commands.add_parser("build-3d-scene", 
                        help="Build a 3D scene from the input video and save the output PLY",)
    scene_command.add_argument("--matching", choices=["sequential", "exhaustive"],
                               help="COLMAP matching strategy (default: exhaustive)")
    scene_command.add_argument("--experiment-config", type=Path)
    collect_command = commands.add_parser("experiment-collect", help="Collect and hash a stopped private attempt")
    collect_command.add_argument("attempt", type=Path)
    collect_command.add_argument("--expected-input-sha256")
    collect_command.add_argument("--stopped", action="store_true",
                                 help="Confirm the attempt stopped even if its manifest did not finalize")
    verify_command = commands.add_parser("experiment-verify", help="Check a collected attempt's bytes and SHA-256")
    verify_command.add_argument("attempt", type=Path)
    
    argv = sys.argv[1:]
    if argv[:1] in (["run-process"], ["process-next"], ["work-loop"]):
        if "--" not in argv:
            if "-h" in argv or "--help" in argv:
                parser.parse_args(argv)
            parser.error(f"{argv[0]} requires -- before the processing command")
        separator = argv.index("--")
        args = parser.parse_args(argv[:separator])
        args.processor = argv[separator + 1:]
        if not args.processor:
            parser.error(f"{argv[0]} requires a processing command after --")
    else:
        args = parser.parse_args(argv)
    try:
        if args.action in {"experiment-collect", "experiment-verify"}:
            try:
                if args.action == "experiment-verify":
                    status = verify(args.attempt)
                else:
                    expected = args.expected_input_sha256
                    if expected and not re.fullmatch(SHA256_PATTERN, expected):
                        parser.error("Expected input SHA-256 must use 64 lowercase hex characters")
                    status = collect(args.attempt, expected, stopped=args.stopped)["evidence_status"]
            except (OSError, ValueError, KeyError):
                parser.exit(1, "Could not collect or verify this experiment attempt\n")
            print(f"Experiment evidence: {status}")
            if status != "collected":
                parser.exit(2)
            return
        settings = None
        managed = args.action == "build-3d-scene" and SETTINGS_ENV in os.environ
        if managed:
            settings = ExperimentSettings.parse(json.loads(os.environ[SETTINGS_ENV]))
        elif args.action in {"process-next", "work-loop", "build-3d-scene"}:
            config_path = args.experiment_config or os.getenv(CONFIG_ENV)
            if config_path:
                settings = ExperimentSettings.load(Path(config_path))
        if settings and args.action in {"process-next", "work-loop"}:
            if "build-3d-scene" not in args.processor:
                raise ExperimentConfigError("Experiment Mode requires the built-in build-3d-scene processor")
            explicit = processor_matching(args.processor)
            resolve_matching(False, None, explicit, settings.matching)
            args.experiment_settings = settings

        if args.action == "build-3d-scene":
            input_video = os.getenv("BANGPICK_INPUT_VIDEO")
            output_ply = os.getenv("BANGPICK_OUTPUT_PLY")

            if not input_video or not output_ply:
                parser.error("BANGPICK_INPUT_VIDEO and BANGPICK_OUTPUT_PLY environment variables must be set for build-3d-scene")
            
            try:
                script = os.getenv("BANGPICK_SPLAT_TRANSFORM_SCRIPT")
                if not script:
                    raise CollisionMeshError("BANGPICK_SPLAT_TRANSFORM_SCRIPT "
                                             "환경변수에 SplatTransform 실행 스크립트 "
                                             "경로를 설정해야 합니다",
                                             code="SPLAT_TRANSFORM_NOT_FOUND")

                script_path, node_executable = resolve_collision_tools(Path(script))
                # 프레임 추출·COLMAP·학습 전에 메타데이터를 만들 인터프리터를 확인함.
                check_scene_metadata_environment()
                output_path = Path(output_ply)

                if not settings:
                    build_3d_scene(Path(input_video), Path(output_ply), matching=args.matching or "exhaustive")
                else:
                    _run_experiment_scene(args, settings, managed, Path(input_video), output_path)
                generate_collision_mesh(output_path, output_path.parent / "collision", splat_transform_script=script_path, node_executable=node_executable,)

            except (PreprocessError, ColmapError, TrainingError, CollisionMeshError, SceneMetadataError) as error:
                failure = {"code": error.code}

                if isinstance(error, InsufficientRegisteredImagesError):
                    failure.update({
                        "matching": error.matching,
                        "registeredImages": error.registered_images,
                        "totalImages": error.total_images,
                    })

                failure_path = Path(output_ply).parent / "failure.json"
                failure_path.parent.mkdir(parents=True, exist_ok=True)

                temporary_path = failure_path.with_suffix(".json.tmp")
                temporary_path.write_text(json.dumps(failure), encoding="utf-8")
                temporary_path.replace(failure_path)
                parser.exit(1, f"{error}\n")
            return
        
        if args.action in {"process-next", "work-loop"}:
            check_builtin_processor_environment(args.processor)
        run(args, Transfers(os.getenv("BANGPICK_API_URL", ""), os.getenv("BANGPICK_MEDIA_WORKER_TOKEN", "")))
        
    except SceneMetadataError as error:
        parser.exit(1, f"Scene metadata environment check failed before claiming a job: {error}\n")
    except TerminationRequested:
        parser.exit(143, "Worker terminated\n")
    except ExperimentConfigError as error:
        parser.exit(2, f"{error}\n")
    except TransferError as error:
        parser.exit(1, f"{error}\n")
    except (ValueError, TypeError, AttributeError, KeyError):
        parser.exit(1, "Invalid local lease or backend response\n")
    except (OSError, EOFError):
        parser.exit(1, "File access or transfer failed; check the work directory and connection\n")
    except KeyboardInterrupt:
        parser.exit(130, "Processing interrupted\n")


def check_builtin_processor_environment(processor: list[str]) -> None:
    """작업을 점유하기 전에 기본 처리 명령이 쓸 메타데이터 환경을 확인함.

    전용 Python을 지정했으면 항상 검사함. 지정하지 않았으면 처리 명령이 이 Worker와 같은
    Python일 때만 현재 프로세스에서 검사하고, 다른 Python이면 build-3d-scene의 학습 전 검사에 맡김.
    """
    if "build-3d-scene" not in processor:
        return
    if metadata_python() is None and not _same_python(processor[0]):
        return
    check_scene_metadata_environment()


def _same_python(executable: str) -> bool:
    # venv의 python은 기본 Python으로 연결된 경우가 있어 링크를 따라가지 않고 경로로 비교함.
    located = shutil.which(executable) or executable
    def normalized(path):
        return os.path.normcase(os.path.abspath(path))
    return normalized(located) == normalized(sys.executable)


def _run_experiment_scene(args, settings, managed, input_video, output_ply):
    matching = resolve_matching(False, None, args.matching, settings.matching)
    with interrupt_on_sigterm():
        if managed:
            directory = os.getenv(ATTEMPT_ENV)
            experiment = Experiment(Path(directory), settings) if directory else None
            build_experiment_scene(input_video, output_ply, matching["effective"], settings, experiment)
        else:
            experiment = Experiment.start(settings, settings.job_id, matching, queued=False)
            try:
                if experiment and input_video.is_file():
                    input_video = experiment.snapshot_input(input_video)
                build_experiment_scene(input_video, output_ply, matching["effective"], settings, experiment)
            finally:
                if experiment:
                    experiment.finish()


if __name__ == "__main__":
    main()
