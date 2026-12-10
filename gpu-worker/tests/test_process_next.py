from argparse import Namespace
import csv
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import random
import sqlite3
from statistics import mean
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch
from uuid import uuid4
import shutil

from bangpick_worker import __main__ as cli
from bangpick_worker import colmap_poses, preprocess
from bangpick_worker.__main__ import ProcessNextResult, ReportedJobFailure, process_next, run
from bangpick_worker.supervisor import local_processing_slot
from bangpick_worker.transfers import TransferError


def write_fake_metadata_modules(root: Path) -> Path:
    """메타데이터 사전 검사가 찾는 yaml·Nerfstudio 모듈의 빈 대체본을 만든다."""
    modules = root / "fake-metadata-modules"
    (modules / "nerfstudio" / "engine").mkdir(parents=True)
    (modules / "yaml.py").write_text("", encoding="utf-8")
    (modules / "nerfstudio" / "__init__.py").write_text("", encoding="utf-8")
    (modules / "nerfstudio" / "engine" / "__init__.py").write_text("", encoding="utf-8")
    (modules / "nerfstudio" / "engine" / "trainer.py").write_text("class TrainerConfig:\n    pass\n", encoding="utf-8")
    return modules


class Backend:
    def __init__(self, *, matching: str | None = None):
        self.matching = matching
        self.job_id = str(uuid4())
        self.lease = str(uuid4())
        self.actions = []
        self.claim_next_calls = 0
        self.fail_claim = False
        self.uploaded = None
        self.uploads = []
        self.fail_upload = False
        self.fail_collision_upload = False
        self.fail_completion = False
        self.fail_download = False
        self.fail_heartbeat = False
        self.fail_failure_report = False
        self.on_upload = None

    def claim_next(self):
        self.claim_next_calls += 1
        if self.fail_claim:
            raise TransferError("Claim response unavailable")
        response = {"jobId": self.job_id, "leaseId": self.lease}
        if self.matching is not None:
            response["matching"] = self.matching
        return response

    def command(self, job_id, action, payload):
        self.actions.append((action, payload))
        if action == "claim":
            return {"leaseId": self.lease, "extension": ".mp4", "transfer": {}}
        if action == "heartbeat":
            if self.fail_heartbeat:
                raise TransferError("Heartbeat unavailable")
            return {"leaseExpiresAt": "2026-11-19T12:00:00Z"}
        if action in {"result-upload", "collision-upload", "metadata-upload"}:
            return {"sizeBytes": payload["sizeBytes"], "action": action}
        if action == "result-complete":
            if self.fail_completion:
                raise TransferError("Completion unavailable")
            return {"status": "RESULT_READY"}
        if action in {"input-failed", "processing-failed"}:
            if self.fail_failure_report:
                raise TransferError("Failure report unavailable")
            return {"status": "QUEUED" if payload["retryable"] else "FAILED"}
        raise AssertionError(f"Unexpected action: {action}")

    def download(self, grant, target):
        if self.fail_download:
            raise TransferError("Download unavailable")
        target.write_bytes(b"video")

    def upload(self, grant, path):
        if self.on_upload is not None:
            self.on_upload()
        if self.fail_upload:
            raise TransferError("Upload unavailable")
        if self.fail_collision_upload and grant.get("action") == "collision-upload":
            raise TransferError("Collision upload unavailable")
        self.uploaded = (path, path.read_bytes())
        self.uploads.append(self.uploaded)


def process_args(work_dir: Path, command: list[str], retryable: bool = False) -> Namespace:
    return Namespace(action="process-next", work_dir=work_dir, processor=command, retryable=retryable)


def write_result_command() -> list[str]:
    return [sys.executable, "-c", "import os; from pathlib import Path; "
            "assert Path(os.environ['BANGPICK_INPUT_VIDEO']).read_bytes() == b'video'; "
            "Path(os.environ['BANGPICK_OUTPUT_PLY']).write_bytes(b'ply\\nend_header\\n')"]


class ProcessNextTests(unittest.TestCase):
    def test_cli_passes_processor_command_after_separator(self):
        backend = Backend()
        with TemporaryDirectory() as temporary:
            arguments = ["bangpick-worker", "process-next", "--work-dir", temporary,
                         "--", *write_result_command()]
            with patch.object(sys, "argv", arguments), patch.object(cli, "Transfers", return_value=backend):
                cli.main()
            self.assertIsNotNone(backend.uploaded)

    def test_one_command_claims_processes_and_records_result(self):
        backend = Backend()
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            job_dir = work_dir / backend.job_id
            job_dir.mkdir()
            (job_dir / "room.ply").write_bytes(b"old result")
            result = process_next(process_args(work_dir, write_result_command()), backend)
            self.assertEqual(result, ProcessNextResult.COMPLETED)
            expected = job_dir / "attempts" / backend.lease / "room.ply"
            self.assertEqual(backend.uploaded, (expected, b"ply\nend_header\n"))
            self.assertEqual((job_dir / "lease").read_text(encoding="ascii"), backend.lease)
            self.assertEqual((job_dir / "room.ply").read_bytes(), b"old result")
        self.assertEqual(backend.claim_next_calls, 1)
        self.assertEqual([action for action, _ in backend.actions],
                         ["claim", "heartbeat", "result-upload", "result-complete"])


    @unittest.skipUnless(
        os.getenv("BANGPICK_RUN_GPU_TEST") == "1",
        "대표 영상 GPU 테스트는 별도로 실행합니다.",
    )

    def test_process_next_builds_scene_from_local_video(self):
        video_path = os.getenv("BANGPICK_TEST_VIDEO")
        work_path = os.getenv("BANGPICK_TEST_WORK_DIR")
        self.assertTrue(video_path, "BANGPICK_TEST_VIDEO에 대표 영상 경로를 지정하세요.")
        self.assertTrue(work_path, "BANGPICK_TEST_WORK_DIR에 결과를 보관할 폴더를 지정하세요.")

        video = Path(video_path).resolve()
        work_dir = Path(work_path).resolve()
        self.assertTrue(video.is_file(), f"대표 영상을 찾을 수 없습니다: {video}")

        backend = Backend(matching="exhaustive")
        expected_ply = work_dir / backend.job_id / "attempts" / backend.lease / "room.ply"

        # -- 뒤의 명령은 supervisor가 별도 프로세스로 실행한다.
        arguments = [
            "bangpick-worker", "process-next", "--work-dir", str(work_dir),
            "--", sys.executable, "-m", "bangpick_worker", "build-3d-scene", "--matching", "{matching}"
        ]

        def download_local_video(grant, target):
            shutil.copyfile(video, target)

        # 실제 OCI 전송만 대체한다. 생성된 PLY는 검토할 수 있도록 디스크에 남긴다.
        with (
            patch.object(sys, "argv", arguments),
            patch.object(cli, "Transfers", return_value=backend),
            patch.object(backend, "download", side_effect=download_local_video),
            patch.object(backend, "upload") as upload,
        ):
            cli.main()

        self.assertEqual(backend.claim_next_calls, 1)
        self.assertTrue(expected_ply.is_file(), f"결과 PLY가 없습니다: {expected_ply}")
        expected_collision = expected_ply.parent / "collision" / "room.collision.glb"
        self.assertTrue(expected_collision.is_file(), "충돌 GLB가 없습니다")
        expected_metadata = expected_ply.with_name("room.meta.json")
        self.assertTrue(expected_metadata.is_file(), "메타데이터가 없습니다")
        self.assertEqual(upload.call_count, 3)
        self.assertEqual(
            [call.args[1] for call in upload.call_args_list],
            [expected_ply, expected_collision, expected_metadata],
        )

        actions = [action for action, _ in backend.actions]
        self.assertIn("heartbeat", actions)
        self.assertEqual(actions[-4:], ["result-upload", "collision-upload", "metadata-upload", "result-complete"])
        print(f"검증한 PLY: {expected_ply}")


    def test_build_3d_scene_reaches_preprocessing_and_reports_failure(self):
        backend = Backend()
        source_dir = Path(__file__).resolve().parents[1] / "src"
        environment = {"PYTHONPATH": str(source_dir), "PYTHONIOENCODING": "utf-8"}
        command = [sys.executable, "-m", "bangpick_worker", "build-3d-scene"]

        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            attempt_dir = work_dir / backend.job_id / "attempts" / backend.lease
            # 입력 영상 경로를 확인한 뒤 FFmpeg를 시작하기 전에 전처리가 실패하도록 한다.
            (attempt_dir / "images").mkdir(parents=True)
            script = work_dir / "unused-collision-cli.py"
            script.write_text("raise AssertionError('must stop before collision')", encoding="utf-8")
            # 사전 검사만 통과시키고 실제 외부 도구 실행 전의 전처리 실패를 확인함.
            environment.update({
                "BANGPICK_SPLAT_TRANSFORM_SCRIPT": str(script),
                "PATH": str(Path(sys.executable).parent) + os.pathsep + os.environ.get("PATH", ""),
                "PYTHONPATH": os.pathsep.join([str(source_dir), str(write_fake_metadata_modules(work_dir))]),
                # 셸에 전용 Python이 설정돼 있어도 기본 단일 환경 경로를 검사함.
                "BANGPICK_SCENE_METADATA_PYTHON": "",
            })
            node = work_dir / ("node.exe" if os.name == "nt" else "node")
            shutil.copyfile(sys.executable, node)
            if os.name != "nt":
                node.chmod(0o755)
            environment["PATH"] = str(work_dir) + os.pathsep + environment["PATH"]

            stderr_path = work_dir / "child-stderr.txt"
            with stderr_path.open("wb") as stderr, patch.dict(os.environ, environment):
                start_child = partial(subprocess.Popen, stderr=stderr)
                with patch("bangpick_worker.supervisor.subprocess.Popen", new=start_child):
                    with self.assertRaises(ReportedJobFailure) as caught:
                        process_next(process_args(work_dir, command), backend)

            self.assertIn("프레임 출력 디렉터리가 이미 존재합니다", stderr_path.read_text(encoding="utf-8"))
            self.assertFalse((attempt_dir / "room.ply").exists())

        self.assertEqual(caught.exception.status, "FAILED")
        self.assertEqual([action for action, _ in backend.actions],
                         ["claim", "heartbeat", "processing-failed"])
        self.assertIsNone(backend.uploaded)

    def test_slot_is_held_before_claiming(self):
        backend = Backend()
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            with local_processing_slot(work_dir):
                with self.assertRaisesRegex(TransferError, "already processing"):
                    run(process_args(work_dir, write_result_command()), backend)
                with self.assertRaisesRegex(TransferError, "already processing"):
                    run(Namespace(action="download-next", work_dir=work_dir), backend)
        self.assertEqual(backend.claim_next_calls, 0)

    def test_other_process_holding_same_work_dir_blocks_claim(self):
        backend = Backend()
        holder_code = """
from pathlib import Path
import sys
from bangpick_worker.supervisor import local_processing_slot
with local_processing_slot(Path(sys.argv[1])):
    Path(sys.argv[2]).write_text('locked', encoding='ascii')
    sys.stdin.read(1)
"""
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            ready = work_dir / "holder-ready"
            environment = os.environ.copy()
            source_dir = Path(__file__).resolve().parents[1] / "src"
            environment["PYTHONPATH"] = str(source_dir) + os.pathsep + environment.get("PYTHONPATH", "")
            holder = subprocess.Popen(
                [sys.executable, "-c", holder_code, str(work_dir), str(ready)],
                stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                text=True, env=environment,
            )
            try:
                deadline = time.monotonic() + 5
                while not ready.is_file() and holder.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(ready.is_file(), "Separate process did not acquire the slot")
                with self.assertRaisesRegex(TransferError, "already processing"):
                    process_next(process_args(work_dir, write_result_command()), backend)
                self.assertEqual(backend.claim_next_calls, 0)
            finally:
                if holder.poll() is None:
                    holder.stdin.close()
                    try:
                        holder.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        holder.kill()
                        holder.wait()
                holder.stderr.close()
            self.assertEqual(holder.returncode, 0)
            with local_processing_slot(work_dir):
                pass

    def test_slot_stays_held_during_upload_and_releases_after_completion(self):
        backend = Backend()
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)

            def assert_locked():
                with self.assertRaisesRegex(TransferError, "already processing"):
                    with local_processing_slot(work_dir):
                        pass

            backend.on_upload = assert_locked
            run(process_args(work_dir, write_result_command()), backend)
            with local_processing_slot(work_dir):
                pass

    def test_empty_queue_does_not_start_processor(self):
        class EmptyBackend:
            def claim_next(self):
                return None

        with TemporaryDirectory() as temporary:
            result = process_next(process_args(Path(temporary), ["missing-processor"]), EmptyBackend())
            self.assertEqual(result, ProcessNextResult.NO_JOB)
            self.assertEqual([path for path in Path(temporary).iterdir() if path.is_dir()], [])

    def test_missing_result_reports_processing_failure_before_upload(self):
        backend = Backend()
        with TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(ReportedJobFailure, "must be a PLY") as caught:
                run(process_args(Path(temporary), [sys.executable, "-c", "pass"]), backend)
        self.assertEqual(caught.exception.status, "FAILED")
        self.assertEqual([action for action, _ in backend.actions],
                         ["claim", "heartbeat", "processing-failed"])

    def test_nonzero_processor_exit_reports_terminal_failure(self):
        backend = Backend()
        with TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(ReportedJobFailure, "exited with code 7") as caught:
                run(process_args(Path(temporary),
                                 [sys.executable, "-c", "import sys; sys.exit(7)"]), backend)
        self.assertEqual(caught.exception.status, "FAILED")
        self.assertEqual([action for action, _ in backend.actions],
                         ["claim", "heartbeat", "processing-failed"])
        self.assertEqual(backend.actions[-1][1], {"leaseId": backend.lease, "retryable": False})

    def test_processor_start_failure_is_reported(self):
        backend = Backend()
        with TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(ReportedJobFailure, "Could not start"):
                run(process_args(Path(temporary), ["missing-processor"]), backend)
        self.assertEqual([action for action, _ in backend.actions],
                         ["claim", "heartbeat", "processing-failed"])
        self.assertEqual(backend.actions[-1][1], {"leaseId": backend.lease, "retryable": False})

    def test_upload_failure_keeps_lease_and_does_not_requeue(self):
        backend = Backend()
        backend.fail_upload = True
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            with self.assertRaisesRegex(TransferError, "retry upload") as caught:
                run(process_args(work_dir, write_result_command()), backend)
            self.assertNotIsInstance(caught.exception, ReportedJobFailure)
            self.assertEqual((work_dir / backend.job_id / "lease").read_text(encoding="ascii"), backend.lease)
            self.assertTrue((work_dir / backend.job_id / "attempts" / backend.lease / "room.ply").is_file())
        self.assertEqual([action for action, _ in backend.actions],
                         ["claim", "heartbeat", "result-upload"])

    def test_completion_failure_keeps_lease_for_completion_retry(self):
        backend = Backend()
        backend.fail_completion = True
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            with self.assertRaisesRegex(TransferError, "retry complete") as caught:
                run(process_args(work_dir, write_result_command()), backend)
            self.assertNotIsInstance(caught.exception, ReportedJobFailure)
            self.assertEqual((work_dir / backend.job_id / "lease").read_text(encoding="ascii"), backend.lease)
        self.assertEqual([action for action, _ in backend.actions],
                         ["claim", "heartbeat", "result-upload", "result-complete"])

    def test_input_failure_is_reported_before_continuing(self):
        backend = Backend()
        backend.fail_download = True
        with TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(ReportedJobFailure, "Download unavailable") as caught:
                process_next(process_args(Path(temporary), write_result_command()), backend)
        self.assertEqual((caught.exception.job_id, caught.exception.status), (backend.job_id, "QUEUED"))
        self.assertEqual([action for action, _ in backend.actions], ["claim", "input-failed"])

    def test_unconfirmed_failure_report_is_not_safe_to_continue(self):
        backend = Backend()
        backend.fail_download = True
        backend.fail_failure_report = True
        with TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(TransferError, "did not confirm") as caught:
                process_next(process_args(Path(temporary), write_result_command()), backend)
        self.assertNotIsInstance(caught.exception, ReportedJobFailure)
        self.assertEqual([action for action, _ in backend.actions], ["claim", "input-failed"])

    def test_unconfirmed_heartbeat_is_not_safe_to_continue(self):
        backend = Backend()
        backend.fail_heartbeat = True
        with TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(TransferError, "Heartbeat unavailable") as caught:
                process_next(process_args(Path(temporary), write_result_command()), backend)
        self.assertNotIsInstance(caught.exception, ReportedJobFailure)
        self.assertEqual([action for action, _ in backend.actions], ["claim", "heartbeat"])

    def test_unconfirmed_claim_response_is_not_safe_to_continue(self):
        backend = Backend()
        backend.fail_claim = True
        with TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(TransferError, "Claim response unavailable") as caught:
                process_next(process_args(Path(temporary), write_result_command()), backend)
        self.assertNotIsInstance(caught.exception, ReportedJobFailure)
        self.assertEqual(backend.claim_next_calls, 1)
        self.assertEqual(backend.actions, [])


class HdrPreprocessingComparisonTests(unittest.TestCase):
    @unittest.skipUnless(
        os.getenv("BANGPICK_RUN_HDR_COMPARISON") == "1",
        "실제 영상의 HDR 변환 비교는 별도로 실행합니다.",
    )
    def test_hdr_conversion_effect_on_camera_registration(self):
        """같은 영상에서 변환 유무만 바꿔 실제 전처리·카메라 등록을 비교함."""
        video_path = os.getenv("BANGPICK_TEST_VIDEO")
        work_path = os.getenv("BANGPICK_TEST_WORK_DIR")
        self.assertTrue(video_path, "BANGPICK_TEST_VIDEO를 지정하세요.")
        self.assertTrue(work_path, "BANGPICK_TEST_WORK_DIR를 지정하세요.")
        video = Path(video_path).resolve()
        self.assertTrue(video.is_file(), "대표 영상이 없습니다.")
        for executable in ("ffmpeg", "colmap"):
            self.assertIsNotNone(shutil.which(executable), executable)

        # 실행마다 새 폴더를 사용해 이전 DB·이미지와 섞이지 않게 함.
        output = Path(work_path).resolve() / f"hdr-comparison-{uuid4().hex[:12]}"
        output.mkdir(parents=True)
        real_run = subprocess.run
        probe = real_run(
            ["ffmpeg", "-hide_banner", "-i", str(video)],
            capture_output=True, encoding="utf-8", errors="replace", timeout=30,
        )
        (output / "input-probe.log").write_text(probe.stderr, encoding="utf-8")
        # 이 테스트의 변환 조건은 초기 프로토타입과 같은 HLG 입력을 대상으로 함.
        self.assertIn("arib-std-b67", probe.stderr, "HLG 영상으로 비교해야 합니다.")

        filters = {
            "baseline": "fps=6",
            "hdr_to_sdr": (
                "fps=6,zscale=transfer=linear:npl=100,format=gbrpf32le,"
                "zscale=primaries=bt709,tonemap=hable:desat=2,"
                "zscale=transfer=bt709:matrix=bt709:range=full,format=yuvj444p"
            ),
        }
        report = {
            "source_sha256": hashlib.sha256(video.read_bytes()).hexdigest(),
            "matching": "sequential",
            "filters": filters,
            "runs": [],
            "scope": "실제 전처리와 COLMAP. 큐·OCI·3DGS 학습은 실행하지 않음",
        }
        original_colmap = colmap_poses._run_colmap

        class RegistrationMeasured(Exception):
            """등록 기준 통과를 확인한 뒤 실제 학습을 시작하지 않도록 중단함."""

        # 반복 변동을 확인하고, 실행 순서 영향이 한 조건에 몰리지 않도록 번갈아 배치함.
        for repeat in range(1, 4):
            modes = ("baseline", "hdr_to_sdr") if repeat % 2 else ("hdr_to_sdr", "baseline")
            for mode in modes:
                attempt = output / f"{mode}-{repeat}"
                attempt.mkdir()
                row = {"mode": mode, "repeat": repeat, "stages": []}
                report["runs"].append(row)
                started = time.perf_counter()

                def execute_actual(command, *args, **kwargs):
                    # 현재 편집 중인 필터와 무관하게 두 비교 조건을 명시적으로 고정함.
                    if Path(str(command[0])).stem.lower() == "ffmpeg":
                        command = list(command)
                        command[command.index("-vf") + 1] = filters[mode]
                        row["ffmpeg_command"] = command
                    return real_run(command, *args, **kwargs)

                def record_colmap(executable, command, *arguments):
                    stage_started = time.perf_counter()
                    log = original_colmap(executable, command, *arguments)
                    if "--help" in arguments:
                        return log
                    (attempt / f"{command}.log").write_text(log, encoding="utf-8")
                    row["stages"].append({
                        "command": [executable, command, *arguments],
                        "seconds": round(time.perf_counter() - stage_started, 3),
                    })
                    if command == "mapper":
                        sparse = Path(arguments[arguments.index("--output_path") + 1])
                        # 제품 코드가 기준 미달 결과를 정리하기 전에 실험 증거를 보존함.
                        shutil.copytree(sparse.parent, attempt / "colmap-evidence")
                        row["models"] = {
                            model.name: {
                                "registered": colmap_poses._read_record_count(model / "images.bin"),
                                "points3d": colmap_poses._read_record_count(model / "points3D.bin"),
                            }
                            for model in sorted(sparse.iterdir()) if model.is_dir()
                        }
                    return log

                def stop_before_training(*args, **kwargs):
                    raise RegistrationMeasured()

                print(f"HDR comparison: {mode}, repeat {repeat}", flush=True)
                try:
                    with (
                        # 편집 중인 video_filter 참조는 테스트에서만 제공하고 제품 파일은 보존함.
                        patch.object(preprocess, "video_filter", "fps=6", create=True),
                        patch.object(subprocess, "run", side_effect=execute_actual),
                        patch.object(colmap_poses, "_run_colmap", side_effect=record_colmap),
                        patch.object(cli, "train_3dgs", side_effect=stop_before_training),
                    ):
                        cli.build_3d_scene(video, attempt / "room.ply", matching="sequential")
                except colmap_poses.InsufficientRegisteredImagesError:
                    row["passed_registration_gate"] = False
                except RegistrationMeasured:
                    row["passed_registration_gate"] = True
                finally:
                    row["seconds"] = round(time.perf_counter() - started, 3)
                    row["extracted"] = len(list((attempt / "images").glob("*.jpg")))
                    (output / "results.json").write_text(
                        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8",
                    )

                self.assertTrue(row.get("models"), "COLMAP 모델이 생성되지 않았습니다.")
                row["registered"] = max(model["registered"] for model in row["models"].values())
                print(json.dumps(row, ensure_ascii=False), flush=True)
                self.assertFalse((attempt / "room.ply").exists())

        self.assertEqual(len({row["extracted"] for row in report["runs"]}), 1)
        # 변환이 개선됐다는 결론을 미리 assert하지 않음. 실제 측정값으로 판단함.
        (output / "results.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8",
        )
        print(f"HDR comparison results: {output}", flush=True)


class HdrVisualReviewTests(unittest.TestCase):
    @unittest.skipUnless(
        os.getenv("BANGPICK_RUN_HDR_VISUAL_TEST") == "1",
        "기존 JPG로 블라인드 비교판을 만들 때만 실행합니다.",
    )
    def test_build_blind_review_from_existing_frames(self):
        """기존 A/B 이미지로 비교판·평가 CSV를 생성하며 화질 우열은 판정하지 않음."""
        from PIL import Image, ImageDraw

        input_path = os.getenv("BANGPICK_HDR_IMAGE_ROOT")
        work_path = os.getenv("BANGPICK_TEST_WORK_DIR")
        self.assertTrue(input_path, "BANGPICK_HDR_IMAGE_ROOT에 기존 비교 실험 폴더를 지정하세요.")
        self.assertTrue(work_path, "BANGPICK_TEST_WORK_DIR를 지정하세요.")
        source = Path(input_path).resolve()
        folders = {
            "baseline": source / "baseline-1" / "images",
            "hdr_to_sdr": source / "hdr_to_sdr-1" / "images",
        }
        names = {
            mode: sorted(path.name for path in folder.glob("*.jpg"))
            for mode, folder in folders.items()
        }
        self.assertEqual(names["baseline"], names["hdr_to_sdr"])
        self.assertGreaterEqual(len(names["baseline"]), 20)

        output = Path(work_path).resolve() / f"hdr-visual-{uuid4().hex[:12]}"
        review = output / "review"
        pairs_dir = review / "pairs"
        pairs_dir.mkdir(parents=True)

        # 이미지 내용을 보기 전에 양 끝을 포함한 균등 간격 20프레임을 고정함.
        total = len(names["baseline"])
        selected = [round(index * (total - 1) / 19) for index in range(20)]
        seed = 20261204
        left_modes = ["baseline"] * 10 + ["hdr_to_sdr"] * 10
        random.Random(seed).shuffle(left_modes)
        rows, key_rows = [], []
        crop_centers = ((0.25, 0.25), (0.75, 0.25), (0.25, 0.75),
                        (0.75, 0.75), (0.5, 0.5))

        for number, (index, left_mode) in enumerate(zip(selected, left_modes), start=1):
            pair_id = f"P{number:02d}"
            name = names["baseline"][index]
            right_mode = "hdr_to_sdr" if left_mode == "baseline" else "baseline"
            paths = {"L": folders[left_mode] / name, "R": folders[right_mode] / name}
            images = {}
            for side, path in paths.items():
                with Image.open(path) as image:
                    images[side] = image.convert("RGB")
                shutil.copyfile(path, pairs_dir / f"{pair_id}-{side}.jpg")
            self.assertEqual(images["L"].size, images["R"].size)
            width, height = images["L"].size
            self.assertGreaterEqual(min(width, height), 320)

            # 전체 비교판만 같은 비율로 축소하고, 원본 JPG도 별도로 제공함.
            panel_width = min(432, width)
            panel_height = round(height * panel_width / width)
            overview = Image.new("RGB", (panel_width * 2, panel_height + 40), "#eeeeee")
            draw = ImageDraw.Draw(overview)
            for column, side in enumerate(("L", "R")):
                draw.text((column * panel_width + 12, 12), f"{pair_id} / {side}", fill="black")
                thumbnail = images[side].resize((panel_width, panel_height), Image.Resampling.LANCZOS)
                overview.paste(thumbnail, (column * panel_width, 40))
            overview.save(pairs_dir / f"{pair_id}-overview.png")

            # 4분면과 중앙의 동일 좌표를 320px 원본 크기로 잘라 확대판에 배치함.
            details = Image.new("RGB", (640, len(crop_centers) * 350), "#eeeeee")
            draw = ImageDraw.Draw(details)
            boxes = []
            for region, (cx, cy) in enumerate(crop_centers):
                x = min(max(round(width * cx) - 160, 0), width - 320)
                y = min(max(round(height * cy) - 160, 0), height - 320)
                box = (x, y, x + 320, y + 320)
                boxes.append(box)
                for column, side in enumerate(("L", "R")):
                    draw.text((column * 320 + 8, region * 350 + 8),
                              f"{side} / region {region + 1}", fill="black")
                    details.paste(images[side].crop(box), (column * 320, region * 350 + 30))
            details.save(pairs_dir / f"{pair_id}-details.png")

            row = {"pair_id": pair_id, "frame_number": index + 1,
                   "time_seconds_approx": round(index / 6, 2)}
            rows.append(row)
            key_rows.append({**row, "source_name": name, "left": left_mode,
                             "right": right_mode, "crop_boxes": boxes,
                             "sha256": {side: hashlib.sha256(path.read_bytes()).hexdigest()
                                        for side, path in paths.items()}})

        fields = ["evaluator", "pair_id", "frame_number", "time_seconds_approx",
                  "highlights", "shadows", "color_brightness", "overall", "notes"]
        with (review / "evaluation.csv").open("w", encoding="utf-8-sig", newline="") as file:
            writer = csv.DictWriter(file, fieldnames=fields)
            writer.writeheader()
            writer.writerows(rows)

        # 정답표는 평가 폴더 밖에 두고 화면과 평가 CSV에는 조건명을 넣지 않음.
        (output / "answer-key.json").write_text(
            json.dumps({"seed": seed, "fps": 6, "total_frames": total, "pairs": key_rows},
                       ensure_ascii=False, indent=2), encoding="utf-8",
        )
        cards = []
        for row in rows:
            pair_id = row["pair_id"]
            choices = "".join(
                f'<label>{label}<select data-field="{field}">'
                '<option value="">미평가</option><option value="L">왼쪽</option>'
                '<option value="R">오른쪽</option><option value="tie">동등</option>'
                '<option value="uncertain">판단 불가</option></select></label>'
                for field, label in (("highlights", "밝은 영역의 세부"), ("shadows", "어두운 영역의 세부"),
                                     ("color_brightness", "색상·밝기"), ("overall", "전체 활용성"))
            )
            cards.append(
                f'<section data-pair="{pair_id}"><h2>{pair_id} · frame {row["frame_number"]}'
                f' · 약 {row["time_seconds_approx"]}초</h2>'
                f'<img src="pairs/{pair_id}-overview.png" alt="{pair_id} 좌우 비교">'
                '<p>원본 크기 JPG: '
                f'<a target="_blank" href="pairs/{pair_id}-L.jpg">왼쪽</a> · '
                f'<a target="_blank" href="pairs/{pair_id}-R.jpg">오른쪽</a> · '
                f'<a target="_blank" href="pairs/{pair_id}-details.png">동일 위치 원본 크기 확대판</a></p>'
                f'<div class="choices">{choices}</div>'
                '<label>선택 이유·관찰 내용<textarea data-field="notes"></textarea></label></section>'
            )
        html = '''<!doctype html><html lang="ko"><meta charset="utf-8">
<title>HDR 이미지 블라인드 비교</title>
<style>body{font:16px system-ui;max-width:1000px;margin:30px auto;padding:0 18px;background:#f5f6f8;color:#17202a}
section{background:white;margin:24px 0;padding:22px;border-radius:12px}img{width:100%;max-width:864px;display:block}
.choices{display:flex;gap:18px;flex-wrap:wrap}label{display:block;margin:12px 0}select,input{padding:8px;margin-left:8px}
textarea{display:block;width:96%;min-height:65px}button{padding:12px 20px;cursor:pointer}header{position:sticky;top:0;background:#f5f6f8;padding:10px 0}</style>
<header><strong>이미지 20쌍 블라인드 비교</strong> <label>평가자 ID<input id="evaluator"></label>
<button id="download">평가 CSV 저장</button> <span id="saved"></span></header>
<p>좌우는 쌍마다 무작위입니다. 같은 SDR 화면·같은 확대율에서 세부 표현과 부자연스러운 색상·밝기를 비교하세요.
단순히 더 밝은 쪽을 고르지 말고 동등·판단 불가도 사용하세요. 실제 색상 정확성은 기준 사진 없이 판정할 수 없습니다.</p>
<p>평가는 이 화면에서 외부로 전송되지 않습니다. 입력은 자동 저장되지 않으므로 종료 전에 CSV를 저장하세요.
정답표는 평가를 마칠 때까지 열지 마세요.</p>
''' + "".join(cards) + '''<script>
const items=ITEMS, fields=FIELDS;
function quote(v){return '"'+String(v??'').replaceAll('"','""')+'"'}
document.getElementById('download').onclick=()=>{
 const output=[fields.map(quote).join(',')];
 for(const item of items){const section=document.querySelector('[data-pair="'+item.pair_id+'"]');
 const row={...item,evaluator:document.getElementById('evaluator').value};
 for(const input of section.querySelectorAll('[data-field]'))row[input.dataset.field]=input.value;
 output.push(fields.map(field=>quote(row[field])).join(','));}
 const blob=new Blob(['\\ufeff'+output.join('\\r\\n')],{type:'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(blob), a=document.createElement('a');a.href=url;a.download='hdr-visual-evaluation.csv';a.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);document.getElementById('saved').textContent='CSV 저장을 요청했습니다';};
</script></html>'''
        html = html.replace("const items=ITEMS, fields=FIELDS;",
                            f"const items={json.dumps(rows)}, fields={json.dumps(fields)};")
        (review / "index.html").write_text(html, encoding="utf-8")

        self.assertEqual(len(set(selected)), 20)
        self.assertEqual(left_modes.count("baseline"), 10)
        self.assertNotIn("hdr_to_sdr", html)
        self.assertNotIn("baseline", html)
        self.assertEqual(len(list(pairs_dir.glob("*.jpg"))), 40)
        self.assertEqual(len(list(pairs_dir.glob("*.png"))), 40)
        with (review / "evaluation.csv").open(encoding="utf-8-sig", newline="") as file:
            evaluation = list(csv.DictReader(file))
        self.assertEqual(len(evaluation), 20)
        self.assertTrue(all(not row["overall"] for row in evaluation))
        print(f"Blind review: {review / 'index.html'}", flush=True)
        print("이미지 생성과 구성을 검증했습니다. 사람의 평가는 아직 진행하지 않았습니다.", flush=True)


class HdrMatchingEvidenceTests(unittest.TestCase):
    @unittest.skipUnless(
        os.getenv("BANGPICK_RUN_HDR_MATCH_ANALYSIS") == "1",
        "보존된 HDR 비교 실험의 실제 매칭 DB를 분석할 때만 실행합니다.",
    )
    def test_compare_matching_evidence_from_saved_databases(self):
        """이미 실행한 6개 DB를 읽어 톤 매핑과 실제 특징점 매칭의 관계를 집계함."""
        source_path = os.getenv("BANGPICK_HDR_IMAGE_ROOT")
        work_path = os.getenv("BANGPICK_TEST_WORK_DIR")
        self.assertTrue(source_path, "BANGPICK_HDR_IMAGE_ROOT를 지정하세요.")
        self.assertTrue(work_path, "BANGPICK_TEST_WORK_DIR를 지정하세요.")
        source = Path(source_path).resolve()
        experiment = json.loads((source / "results.json").read_text(encoding="utf-8"))
        self.assertEqual(experiment["matching"], "sequential")
        self.assertEqual(len(experiment["runs"]), 6)
        output = Path(work_path).resolve() / f"hdr-matching-analysis-{uuid4().hex[:12]}"
        output.mkdir(parents=True)
        records = []

        for run in experiment["runs"]:
            folder = source / f"{run['mode']}-{run['repeat']}"
            database = folder / "colmap-evidence" / "database.db"
            self.assertTrue(database.is_file())
            # 원본 DB는 변경하지 않고 읽기 전용으로 열음.
            with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as connection:
                image_count = connection.execute("SELECT COUNT(*) FROM images").fetchone()[0]
                features = connection.execute("SELECT COALESCE(SUM(rows), 0) FROM keypoints").fetchone()[0]
                compared = connection.execute("SELECT COUNT(*) FROM two_view_geometries").fetchone()[0]
                matched_pairs, raw_matches = connection.execute(
                    "SELECT COUNT(*), COALESCE(SUM(rows), 0) FROM matches WHERE rows > 0"
                ).fetchone()
                verified = connection.execute(
                    "SELECT pair_id, rows FROM two_view_geometries WHERE rows > 0"
                ).fetchall()
                paired_raw, paired_inliers = connection.execute(
                    "SELECT COALESCE(SUM(m.rows), 0), COALESCE(SUM(g.rows), 0) "
                    "FROM matches m JOIN two_view_geometries g ON m.pair_id = g.pair_id "
                    "WHERE m.rows > 0 AND g.rows > 0"
                ).fetchone()
                geometries = dict(connection.execute(
                    "SELECT config, COUNT(*) FROM two_view_geometries WHERE rows > 0 GROUP BY config"
                ).fetchall())

            connected = set()
            for pair_id, count in verified:
                first, second = divmod(pair_id, 2147483647)
                self.assertLess(first, second)
                connected.update((first, second))
            models = {
                directory.name: {
                    "registered": colmap_poses._read_record_count(directory / "images.bin"),
                    "points3d": colmap_poses._read_record_count(directory / "points3D.bin"),
                }
                for directory in sorted((folder / "colmap-evidence" / "sparse").iterdir())
                if directory.is_dir()
            }
            selected = max(models.values(), key=lambda model: model["registered"])
            self.assertEqual(image_count, run["extracted"])
            self.assertEqual(selected["registered"], run["registered"])
            records.append({
                "mode": run["mode"], "repeat": run["repeat"], "images": image_count,
                "features": features, "compared_pairs": compared,
                "raw_matched_pairs": matched_pairs, "raw_matches": raw_matches,
                "verified_pairs": len(verified), "verified_matches": sum(count for _, count in verified),
                "connected_images": len(connected),
                # 통과한 쌍만 대상으로 계산한 비율이며 전체 후보의 정답률이 아님.
                "inlier_fraction_within_verified_pairs": paired_inliers / paired_raw if paired_raw else None,
                "registered": selected["registered"], "points3d": selected["points3d"],
                "pipeline_seconds": run["seconds"], "geometry_configs": geometries,
            })

        numeric = ("features", "compared_pairs", "raw_matched_pairs", "raw_matches", "verified_pairs",
                   "verified_matches", "connected_images", "inlier_fraction_within_verified_pairs",
                   "registered", "points3d", "pipeline_seconds")
        summary = {}
        for mode in ("baseline", "hdr_to_sdr"):
            group = [row for row in records if row["mode"] == mode]
            self.assertEqual(len(group), 3)
            summary[mode] = {key: mean(row[key] for row in group) for key in numeric}
        report = {"source_sha256": experiment["source_sha256"], "matching": "sequential",
                  "scope": "기존 DB 분석. 재매칭·학습·OCI 통신은 실행하지 않음",
                  "runs": records, "means": summary}
        (output / "results.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8",
        )
        columns = ["mode", "repeat", "images", *numeric]
        with (output / "results.csv").open("w", encoding="utf-8-sig", newline="") as file:
            writer = csv.DictWriter(file, fieldnames=columns, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(records)
        print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)
        print(f"Matching evidence: {output}", flush=True)


class HdrExhaustiveComparisonTests(unittest.TestCase):
    @unittest.skipUnless(
        os.getenv("BANGPICK_RUN_HDR_EXHAUSTIVE_TEST") == "1",
        "기존 JPG의 전수 매칭 비교를 명시적으로 실행할 때만 사용합니다.",
    )
    def test_compare_exhaustive_matching_once_per_condition(self):
        """같은 영상의 톤 매핑 전후 JPG를 각각 전수 매칭으로 1회 비교함."""
        source_path = os.getenv("BANGPICK_HDR_IMAGE_ROOT")
        work_path = os.getenv("BANGPICK_TEST_WORK_DIR")
        self.assertTrue(source_path, "BANGPICK_HDR_IMAGE_ROOT를 지정하세요.")
        self.assertTrue(work_path, "BANGPICK_TEST_WORK_DIR를 지정하세요.")
        self.assertIsNotNone(shutil.which("colmap"))
        source = Path(source_path).resolve()
        previous = json.loads((source / "results.json").read_text(encoding="utf-8"))
        output = Path(work_path).resolve() / f"hdr-exhaustive-{uuid4().hex[:12]}"
        output.mkdir(parents=True)
        report = {"matching": "exhaustive", "repetitions_per_condition": 1,
                  "source_sha256": previous["source_sha256"], "runs": [],
                  "scope": "기존 JPG 재사용, 실제 특징점 추출·전수 매칭·mapper. 큐·학습·OCI 제외"}
        original_colmap = colmap_poses._run_colmap
        filenames = {}

        def read_registered_names(path):
            names = set()
            with path.open("rb") as file:
                count = struct.unpack("<Q", file.read(8))[0]
                for _ in range(count):
                    self.assertEqual(len(file.read(64)), 64)
                    name = bytearray()
                    while True:
                        char = file.read(1)
                        self.assertTrue(char, "등록 이미지 정보가 잘렸습니다.")
                        if char == b"\0":
                            break
                        name.extend(char)
                    names.add(name.decode("utf-8"))
                    points = struct.unpack("<Q", file.read(8))[0]
                    file.seek(points * 24, 1)
            return names

        def mean_point_error(path):
            errors = []
            with path.open("rb") as file:
                count = struct.unpack("<Q", file.read(8))[0]
                for _ in range(count):
                    record = struct.unpack("<QdddBBBd", file.read(43))
                    errors.append(record[-1])
                    track_length = struct.unpack("<Q", file.read(8))[0]
                    file.seek(track_length * 8, 1)
            return mean(errors) if errors else None

        for mode in ("baseline", "hdr_to_sdr"):
            images = source / f"{mode}-1" / "images"
            filenames[mode] = sorted(path.name for path in images.glob("*.jpg"))
            self.assertTrue(filenames[mode])
            attempt = output / mode
            attempt.mkdir()
            row = {"mode": mode, "extracted": len(filenames[mode]), "stages": []}
            report["runs"].append(row)

            def record_colmap(executable, command, *arguments):
                started = time.perf_counter()
                log = original_colmap(executable, command, *arguments)
                if "--help" in arguments:
                    return log
                row["stages"].append({"command": [executable, command, *arguments],
                                      "seconds": round(time.perf_counter() - started, 3)})
                (attempt / f"{command}.log").write_text(log, encoding="utf-8")
                if command == "mapper":
                    sparse = Path(arguments[arguments.index("--output_path") + 1])
                    # 기준 미달로 제품 코드가 결과를 정리해도 이번 실험의 증거는 남김.
                    shutil.copytree(sparse.parent, attempt / "colmap-evidence")
                return log

            print(f"Exhaustive comparison: {mode}", flush=True)
            started = time.perf_counter()
            try:
                with patch.object(colmap_poses, "_run_colmap", side_effect=record_colmap):
                    colmap_poses.estimate_camera_poses(images, attempt / "colmap", matching="exhaustive")
                row["passed_registration_gate"] = True
            except colmap_poses.InsufficientRegisteredImagesError:
                row["passed_registration_gate"] = False
            finally:
                row["colmap_seconds"] = round(time.perf_counter() - started, 3)
                (output / "results.json").write_text(
                    json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8",
                )

            evidence = attempt / "colmap-evidence"
            models = {}
            for directory in sorted((evidence / "sparse").iterdir()):
                if not directory.is_dir():
                    continue
                registered = read_registered_names(directory / "images.bin")
                longest = current = 0
                for name in filenames[mode]:
                    current = 0 if name in registered else current + 1
                    longest = max(longest, current)
                models[directory.name] = {
                    "registered": len(registered),
                    "points3d": colmap_poses._read_record_count(directory / "points3D.bin"),
                    "mean_point_reprojection_error_px": mean_point_error(directory / "points3D.bin"),
                    "longest_unregistered_frames": longest,
                }
            self.assertTrue(models)
            selected = max(models, key=lambda name: models[name]["registered"])
            row.update(models=models, selected=selected, **models[selected])
            row["registered_ratio"] = row["registered"] / row["extracted"]
            with sqlite3.connect((evidence / "database.db").as_uri() + "?mode=ro", uri=True) as database:
                row["features"] = database.execute("SELECT SUM(rows) FROM keypoints").fetchone()[0]
                row["compared_pairs"] = database.execute("SELECT COUNT(*) FROM two_view_geometries").fetchone()[0]
                row["verified_pairs"], row["verified_matches"] = database.execute(
                    "SELECT COUNT(*), SUM(rows) FROM two_view_geometries WHERE rows > 0"
                ).fetchone()
            self.assertEqual(row["compared_pairs"], row["extracted"] * (row["extracted"] - 1) // 2)
            (output / "results.json").write_text(
                json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8",
            )
            print(json.dumps({key: value for key, value in row.items() if key != "stages"},
                             ensure_ascii=False), flush=True)

        self.assertEqual(filenames["baseline"], filenames["hdr_to_sdr"])
        self.assertEqual(len(report["runs"]), 2)
        print(f"Exhaustive comparison results: {output}", flush=True)


if __name__ == "__main__":
    unittest.main()
