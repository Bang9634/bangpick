"""Private attempt storage and best-effort timing for the reconstruction path."""

from contextlib import contextmanager, nullcontext
from dataclasses import asdict
from datetime import datetime, timezone
import errno
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile
from threading import Thread
from time import monotonic
from uuid import uuid4

from .experiment_config import ExperimentSettings


CONFIG_ENV = "BANGPICK_EXPERIMENT_CONFIG"
ATTEMPT_ENV = "BANGPICK_EXPERIMENT_ATTEMPT"
SETTINGS_ENV = "BANGPICK_EXPERIMENT_SETTINGS"


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def write_json(path, value):
    with NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False) as file:
        staged = Path(file.name)
        try:
            json.dump(value, file, ensure_ascii=False, indent=2, allow_nan=False)
            file.write("\n")
            file.close()
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)


def link_or_copy(source, target):
    """Publish immutable input/result bytes and avoid a second copy on the same volume."""
    try:
        os.link(source, target)
    except OSError as error:
        if error.errno not in (errno.EXDEV, errno.EPERM, errno.EACCES, errno.ENOSYS, errno.ENOTSUP,
                               errno.EMLINK, errno.EINVAL):
            raise
        with NamedTemporaryFile(dir=target.parent, delete=False) as file:
            staged = Path(file.name)
            try:
                with source.open("rb") as original:
                    shutil.copyfileobj(original, file, length=1024 * 1024)
                file.close()
                # Reserve the name exclusively. Until replacement, a reader sees an empty file.
                with target.open("xb"):
                    pass
                try:
                    staged.replace(target)
                except BaseException:
                    target.unlink(missing_ok=True)
                    raise
            finally:
                staged.unlink(missing_ok=True)


class Experiment:
    def __init__(self, directory, settings, *, standalone=False):
        self.directory = directory
        self.settings = settings
        self.standalone = standalone
        self.started = monotonic()
        self.warned = False

    @classmethod
    def start(cls, settings, job_id, matching, *, queued):
        attempt_id = str(uuid4())
        directory = Path(settings.root) / (job_id or "standalone") / attempt_id
        attempt = cls(directory, settings, standalone=not queued)
        defaults = asdict(ExperimentSettings(settings.root))
        deviations = [key for key, value in asdict(settings).items()
                      if key not in {"root", "job_id", "matching", "min_free_mib"} and value != defaults[key]]
        if matching.get("effective", "exhaustive") != "exhaustive" or matching.get("invalid"):
            deviations.append("matching")
        try:
            directory.mkdir(parents=True, mode=0o700)
            (directory / "logs").mkdir()
            write_json(directory / "manifest.json", {
                "schema_version": 1,
                "experiment": "B00 Instrumented Baseline" if not deviations else "Instrumented reconstruction",
                "baseline_setting_overrides": deviations,
                "historical_baseline": "docs/experiments/0011-runpod-standalone-reconstruction.md",
                "job_id": job_id,
                "attempt_id": attempt_id,
                "entrypoint": "service" if queued else "standalone",
                "started_at": utc_now(),
                "service_status": "in_progress" if queued else "not_applicable",
                "reconstruction_status": "not_started",
                "evidence_status": "pending_collection",
                "settings": {key: value for key, value in asdict(settings).items() if key != "root"},
                "matching": matching,
            })
            free_bytes = shutil.disk_usage(directory).free
            attempt.event("storage", "observed", free_bytes=free_bytes)
            if free_bytes < settings.min_free_mib * 1024 * 1024:
                attempt.event("artifact_storage", "unavailable", reason="minimum_free_space")
            print(f"Experiment attempt {attempt_id} for {job_id or 'standalone'}", file=sys.stderr)
        except OSError:
            attempt.warn("cannot initialize attempt storage")
            return None
        return attempt

    def warn(self, message):
        if not self.warned:
            print(f"Experiment observation incomplete: {message}", file=sys.stderr)
            self.warned = True

    def event(self, stage, status, **details):
        entry = {"stage": stage, "status": status, "utc": utc_now(), **details}
        try:
            data = (json.dumps(entry, ensure_ascii=False, allow_nan=False) + "\n").encode()
            with (self.directory / "logs" / "worker.jsonl").open("ab", buffering=0) as file:
                file.write(data)
        except OSError:
            self.warn("cannot write the attempt journal")

    def records(self):
        with (self.directory / "logs" / "worker.jsonl").open(encoding="utf-8") as file:
            for line in file:
                try:
                    yield json.loads(line)
                except json.JSONDecodeError:
                    continue  # An abrupt stop can leave the last line incomplete.

    def artifacts_enabled(self):
        try:
            return self.settings.preserve_artifacts and not any(
                event["stage"] == "artifact_storage" and event["status"] == "unavailable"
                for event in self.records()
            )
        except OSError:
            self.warn("cannot read the attempt journal")
            return False

    def snapshot_input(self, source):
        if not self.artifacts_enabled():
            return source
        target = self.directory / "input" / ("source" + source.suffix.lower())
        try:
            with self.stage("input_preservation"):
                target.parent.mkdir()
                link_or_copy(source, target)
        except OSError:
            self.event("artifact_storage", "incomplete", reason="input_snapshot_failed")
            return source
        return target

    @contextmanager
    def stage(self, name, **details):
        start = monotonic()
        self.event(name, "started", **details)
        status = "succeeded"
        failure = {}
        try:
            yield
        except BaseException as error:
            status = "interrupted" if isinstance(error, KeyboardInterrupt) else "failed"
            if isinstance(error, subprocess.TimeoutExpired):
                status = "timed_out"
            elif isinstance(error, subprocess.CalledProcessError):
                failure["exit_code"] = error.returncode
            code = getattr(error, "code", None)
            if isinstance(code, str) and code.isascii() and code.replace("_", "").isalnum():
                failure["code"] = code
            raise
        finally:
            self.event(name, status, seconds=round(monotonic() - start, 6), **failure)

    @contextmanager
    def log(self, name):
        try:
            file = (self.directory / "logs" / f"{name}.log").open("a+b")
        except OSError:
            self.event("log", "unavailable", name=name)
            yield None
        else:
            with file:
                yield file

    def command(self, name, arguments, *, timeout, cwd=None):
        """Capture local tool output with a separate log per command."""
        directory = str(self.directory)
        recorded = [Path(arguments[0]).name]
        for argument in arguments[1:]:
            recorded.append(str(argument).replace(directory, "$ATTEMPT"))
        working_directory = str(cwd).replace(directory, "$ATTEMPT") if cwd is not None else None
        with self.stage(name, argv=recorded, cwd=working_directory):
            return self._stream_command(name, arguments, timeout, cwd)

    def _stream_command(self, name, arguments, timeout, cwd):
        from .supervisor import _stop_process

        process_options = {}
        if name.endswith("_help"):
            process_options["env"] = {**os.environ, "COLUMNS": "240"}
        if self.standalone:
            if os.name == "nt":
                process_options["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
            else:
                process_options["start_new_session"] = True
        process = subprocess.Popen(arguments, cwd=cwd, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **process_options)
        output = bytearray()
        limit = 4 * 1024 * 1024 if name.endswith("_help") else 8192

        def drain():
            with process.stdout as stream, self.log(name) as log:
                while chunk := stream.read1(65536):
                    output.extend(chunk)
                    del output[:-limit]
                    if log is not None:
                        try:
                            log.write(chunk)
                            log.flush()
                        except OSError:
                            self.event("log", "unavailable", name=name)
                            log = None

        reader = Thread(target=drain, daemon=True)
        try:
            reader.start()
            return_code = process.wait(timeout=timeout)
        finally:
            if self.standalone:
                _stop_process(process)
            elif process.poll() is None:
                process.kill()
                process.wait()
            if reader.ident is not None:
                reader.join(timeout=1)
        detail = bytes(output)
        if return_code:
            raise subprocess.CalledProcessError(return_code, arguments, output=detail, stderr=detail)
        return subprocess.CompletedProcess(arguments, return_code, stdout=detail)

    def save(self, relative_path, payload):
        try:
            write_json(self.directory / relative_path, payload)
        except OSError:
            self.event("artifact_storage", "incomplete", reason="metadata_write_failed")

    def finish(self, **status):
        path = self.directory / "manifest.json"
        try:
            manifest = json.loads(path.read_text(encoding="utf-8"))
            manifest.update(status)
            events = list(self.records())
            reconstruction = next((event["status"] for event in reversed(events)
                                   if event["stage"] == "reconstruction"), "not_started")
            elapsed = monotonic() - self.started
            manifest.update(ended_at=utc_now(), events=events, reconstruction_status=reconstruction,
                            elapsed_from_attempt_start_seconds=round(elapsed, 6))
            if (reconstruction != "succeeded" or not self.settings.preserve_artifacts
                    or any(event["stage"] in {"artifact_storage", "log"}
                           and event["status"] in {"unavailable", "incomplete"} for event in events)):
                manifest["evidence_status"] = "incomplete"
            write_json(path, manifest)
        except (OSError, ValueError):
            self.warn("cannot finalize the manifest")


def observe(experiment, name, **details):
    return experiment.stage(name, **details) if experiment else nullcontext()
