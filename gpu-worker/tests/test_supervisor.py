import os
import subprocess
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, call, patch

from bangpick_worker import supervisor
from bangpick_worker.supervisor import local_processing_slot, supervise
from bangpick_worker.transfers import TransferError


class RecordingBackend:
    def __init__(self, fail_after=None):
        self.calls = []
        self.fail_after = fail_after

    def command(self, job_id, action, payload):
        self.calls.append((job_id, action, payload))
        if self.fail_after is not None and len(self.calls) > self.fail_after:
            raise TransferError("Heartbeat failed")
        return {"leaseExpiresAt": "2026-11-19T12:00:00Z"}


class SupervisorTests(unittest.TestCase):
    def test_long_process_renews_lease_and_hides_worker_token(self):
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            job_dir = work_dir / "job-1"
            job_dir.mkdir()
            (job_dir / "source.mp4").write_bytes(b"video")
            backend = RecordingBackend()
            command = [sys.executable, "-c", "import os,time; from pathlib import Path; "
                       "Path('token-present').write_text(str('BANGPICK_MEDIA_WORKER_TOKEN' in os.environ)); "
                       "time.sleep(0.25)"]
            with patch.dict(os.environ, {"BANGPICK_MEDIA_WORKER_TOKEN": "secret"}):
                result = supervise("job-1", "lease-1", work_dir, command, backend,
                                   heartbeat_interval=0.05)
            self.assertEqual(result, 0)
            self.assertEqual((job_dir / "token-present").read_text(), "False")
            self.assertGreaterEqual(len(backend.calls), 2)
            self.assertTrue(all(call == ("job-1", "heartbeat", {"leaseId": "lease-1"})
                                for call in backend.calls))

    def test_local_slot_rejects_second_process_and_releases_afterward(self):
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            with local_processing_slot(work_dir):
                with self.assertRaisesRegex(TransferError, "already processing"):
                    with local_processing_slot(work_dir):
                        pass
            with local_processing_slot(work_dir):
                pass

    def test_failed_heartbeat_stops_processing_command(self):
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            (work_dir / "job-1").mkdir()
            (work_dir / "job-1" / "source.mp4").write_bytes(b"video")
            backend = RecordingBackend(fail_after=1)
            with self.assertRaisesRegex(TransferError, "Heartbeat failed"):
                supervise("job-1", "lease-1", work_dir,
                          [sys.executable, "-c", "import time; time.sleep(10)"],
                          backend, heartbeat_interval=0.05)
            self.assertEqual(len(backend.calls), 2)

    def test_missing_command_or_download_does_not_claim_a_slot(self):
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            backend = RecordingBackend()
            with self.assertRaisesRegex(TransferError, "Download the job"):
                supervise("job-1", "lease-1", work_dir, [sys.executable], backend)
            (work_dir / "job-1").mkdir()
            with self.assertRaisesRegex(TransferError, "Download the job"):
                supervise("job-1", "lease-1", work_dir, [sys.executable], backend)
            (work_dir / "job-1" / "source.mp4").write_bytes(b"video")
            with self.assertRaisesRegex(TransferError, "Specify a processing command"):
                supervise("job-1", "lease-1", work_dir, [], backend)
            self.assertEqual(backend.calls, [])


    def test_linux_cleanup_targets_group_after_parent_exit(self):
        process = Mock(pid=12345)
        process.poll.return_value = 0
        process.wait.return_value = 0

        with (
            patch.object(supervisor.os, "name", "posix"),
            patch.object(supervisor.os, "killpg", create=True) as kill_group,
            patch.object(supervisor.signal, "SIGKILL", 9, create=True),
        ):
            supervisor._stop_process(process)

        self.assertEqual(kill_group.call_args_list, [
            call(12345, supervisor.signal.SIGTERM),
            call(12345, 9),
        ])
        process.poll.assert_not_called()

    def test_linux_cleanup_forces_stop_after_wait_timeout(self):
        process = Mock(pid=12345)
        process.wait.side_effect = [
            subprocess.TimeoutExpired("processor", 5),
            -9,
        ]

        with (
            patch.object(supervisor.os, "name", "posix"),
            patch.object(supervisor.os, "killpg", create=True) as kill_group,
            patch.object(supervisor.signal, "SIGKILL", 9, create=True),
        ):
            supervisor._stop_process(process)

        kill_group.assert_any_call(12345, 9)
        self.assertEqual(process.wait.call_count, 2)

    def test_linux_cleanup_accepts_already_missing_group(self):
        process = Mock(pid=12345)
        process.wait.return_value = 0

        with (
            patch.object(supervisor.os, "name", "posix"),
            patch.object(supervisor.os, "killpg", create=True,
                         side_effect=ProcessLookupError) as kill_group,
            patch.object(supervisor.signal, "SIGKILL", 9, create=True),
        ):
            supervisor._stop_process(process)

        self.assertEqual(kill_group.call_count, 2)
        process.wait.assert_called_with(timeout=5)

    def test_linux_cleanup_permission_failure_is_not_ignored(self):
        process = Mock(pid=12345)

        with (
            patch.object(supervisor.os, "name", "posix"),
            patch.object(supervisor.os, "killpg", create=True,
                         side_effect=PermissionError("denied")),
        ):
            with self.assertRaises(PermissionError):
                supervisor._stop_process(process)

    def test_completed_command_is_cleaned_before_return(self):
        for exit_code in (0, 7):
            with self.subTest(exit_code=exit_code), TemporaryDirectory() as temporary:
                work_dir = Path(temporary)
                job_dir = work_dir / "job-1"
                job_dir.mkdir()
                (job_dir / "source.mp4").write_bytes(b"video")
                process = Mock()
                process.wait.return_value = exit_code

                with (
                    patch.object(supervisor.subprocess, "Popen", return_value=process),
                    patch.object(supervisor, "_stop_process") as stop_process,
                ):
                    result = supervise(
                        "job-1", "lease-1", work_dir,
                        ["processor"], RecordingBackend(),
                    )
                    stop_process.assert_called_once_with(process)
                    self.assertEqual(result, exit_code)

    def test_cleanup_failure_does_not_return_success(self):
        with TemporaryDirectory() as temporary:
            work_dir = Path(temporary)
            job_dir = work_dir / "job-1"
            job_dir.mkdir()
            (job_dir / "source.mp4").write_bytes(b"video")
            process = Mock()
            process.wait.return_value = 0

            with (
                patch.object(supervisor.subprocess, "Popen", return_value=process),
                patch.object(supervisor, "_stop_process",
                             side_effect=TransferError("Cleanup failed")),
            ):
                with self.assertRaisesRegex(TransferError, "Cleanup failed"):
                    supervise(
                        "job-1", "lease-1", work_dir,
                        ["processor"], RecordingBackend(),
                    )


if __name__ == "__main__":
    unittest.main()
