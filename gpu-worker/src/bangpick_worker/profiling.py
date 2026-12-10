"""Best-effort device samples for an experiment attempt."""

from contextlib import contextmanager
import csv
from pathlib import Path
import shutil
import subprocess
from threading import Event, Thread
from time import monotonic

from .experiment import utc_now


GPU_FIELDS = (
    "timestamp", "index", "utilization.gpu", "utilization.memory",
    "memory.used", "memory.total", "power.draw", "temperature.gpu",
)


def _sample_host(directory, file, stop):
    writer = csv.writer(file)
    writer.writerow(("utc", "elapsed_seconds", "cpu_used_percent", "ram_total_kib",
                     "ram_available_kib", "disk_free_bytes"))
    start = monotonic()
    previous = None
    while not stop.is_set():
        cpu_percent = ""
        with Path("/proc/stat").open() as stats:
            fields = [int(field) for field in stats.readline().split()[1:9]]
        totals = sum(fields), fields[3] + fields[4]
        if previous and totals[0] > previous[0]:
            cpu_percent = round(100 * (1 - (totals[1] - previous[1]) / (totals[0] - previous[0])), 2)
        previous = totals
        with Path("/proc/meminfo").open() as memory:
            ram = {key: value.split()[0] for key, value in (line.split(":", 1) for line in memory)
                   if key in ("MemTotal", "MemAvailable")}
        writer.writerow((utc_now(), round(monotonic() - start, 3), cpu_percent,
                         ram.get("MemTotal"), ram.get("MemAvailable"), shutil.disk_usage(directory).free))
        file.flush()
        stop.wait(1)


@contextmanager
def profile(experiment):
    if not experiment or not experiment.settings.profile:
        yield
        return
    directory = experiment.directory / "profiling"
    try:
        directory.mkdir()
    except OSError:
        experiment.event("profiling", "unavailable")
        yield
        return

    stop = Event()
    gpu_file = None
    gpu = None

    def sample_host():
        try:
            with (directory / "system.csv").open("w", newline="", encoding="utf-8") as file:
                _sample_host(experiment.directory, file, stop)
        except (OSError, ValueError, IndexError):
            experiment.event("system_sampling", "unavailable")

    host = Thread(target=sample_host, daemon=True)
    try:
        try:
            gpu_file = (directory / "gpu.csv").open("wb")
            gpu_file.write((",".join(GPU_FIELDS) + "\n").encode("ascii"))
            gpu_file.flush()
            gpu = subprocess.Popen(
                ["nvidia-smi", "--query-gpu=" + ",".join(GPU_FIELDS), "--format=csv,noheader,nounits", "-l", "1"],
                stdin=subprocess.DEVNULL, stdout=gpu_file, stderr=subprocess.DEVNULL,
            )
            experiment.event("gpu_sampling", "started", nominal_interval_seconds=1)
        except OSError:
            experiment.event("gpu_sampling", "unavailable")
        try:
            host.start()
        except RuntimeError:
            experiment.event("system_sampling", "unavailable")
        yield
    finally:
        stop.set()
        try:
            if gpu is not None:
                if gpu.poll() is None:
                    gpu.terminate()
                    try:
                        gpu.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        gpu.kill()
                        gpu.wait(timeout=2)
                    experiment.event("gpu_sampling", "stopped")
                else:
                    experiment.event("gpu_sampling", "exited", exit_code=gpu.returncode)
        except (OSError, subprocess.TimeoutExpired):
            experiment.event("gpu_sampling", "cleanup_incomplete")
        finally:
            if gpu_file is not None:
                try:
                    gpu_file.close()
                except OSError:
                    experiment.event("gpu_sampling", "unavailable")
            if host.ident is not None:
                host.join(timeout=2)
