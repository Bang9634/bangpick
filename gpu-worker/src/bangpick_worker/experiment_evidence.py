"""Collect and verify a stopped experiment without holding the service lease."""

import codecs
import csv
import hashlib
from importlib import metadata
import json
import math
import os
from pathlib import Path
import platform
import re
import subprocess
from time import monotonic

from .experiment import utc_now, write_json


TRAIN_RUN = Path("training/scene/splatfacto/train")
SHA256_PATTERN = r"[a-f0-9]{64}"


def _probe(arguments, *, cwd=None):
    try:
        result = subprocess.run(arguments, cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True,
                                text=True, encoding="utf-8", errors="replace", timeout=8, check=True)
        return result.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def record_environment(experiment):
    source = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for path in sorted(source.glob("*.py")):
        digest.update(path.name.encode() + b"\0" + path.read_bytes())
    repo = source.parents[2]
    revision = os.getenv("BANGPICK_SOURCE_REVISION", "")
    dirty = os.getenv("BANGPICK_SOURCE_DIRTY", "")
    image = os.getenv("BANGPICK_IMAGE_DIGEST", "")
    if (repo / "gpu-worker" / "pyproject.toml").is_file():
        revision = _probe(["git", "rev-parse", "HEAD"], cwd=repo) or revision
        status = _probe(["git", "status", "--porcelain", "--", "gpu-worker"], cwd=repo)
        if status is not None:
            dirty = str(bool(status)).lower()
    packages = {}
    for package in metadata.distributions():
        name = package.metadata["Name"]
        if not name:
            continue
        info = {"version": package.version}
        try:
            direct = json.loads(package.read_text("direct_url.json") or "{}")
            commit = direct.get("vcs_info", {}).get("commit_id", "")
            if re.fullmatch(r"[a-f0-9]{7,64}", commit):
                info["commit"] = commit
        except (TypeError, ValueError):
            pass
        packages[name] = info
    try:
        os_release = platform.freedesktop_os_release()
    except OSError:
        os_release = {}
    cuda_runtime = None
    try:
        torch_version = metadata.distribution("torch").locate_file("torch/version.py").read_text(encoding="utf-8")
        match = re.search(r"^cuda(?:\s*:[^=]+)?\s*=\s*['\"]([\d.]+)['\"]", torch_version, re.MULTILINE)
        cuda_runtime = match[1] if match else None
    except (metadata.PackageNotFoundError, OSError):
        pass
    tools = {}
    for name, args, lines in (
        ("ffmpeg", ["ffmpeg", "-version"], 1), ("colmap", ["colmap", "-h"], 2),
        ("cuda_toolkit", ["nvcc", "--version"], 8),
    ):
        value = _probe(args)
        tools[name] = value.splitlines()[:lines] if value else None
    feature_help = _probe(["colmap", "feature_extractor", "--help"])
    if feature_help:
        tools["colmap_feature_defaults"] = [
            line.strip() for line in feature_help.splitlines()
            if line.lstrip().startswith(("--ImageReader.camera_model ", "--SiftExtraction."))
        ]
    gpu = _probe(["nvidia-smi", "--query-gpu=index,name,driver_version,memory.total",
                  "--format=csv,noheader,nounits"])
    experiment.save("environment.json", {
        "python": platform.python_version(), "os": os_release.get("PRETTY_NAME", platform.system()),
        "machine": platform.machine(), "kernel_release": platform.release(),
        "source_revision": revision if re.fullmatch(r"[a-f0-9]{40}", revision) else None,
        "source_dirty": dirty == "true" if dirty in {"true", "false"} else None,
        "worker_python_source_sha256": digest.hexdigest(),
        "image_digest": image if re.fullmatch("sha256:" + SHA256_PATTERN, image) else None,
        "tools": tools, "packages": packages,
        "torch_cuda_runtime": cuda_runtime,
        "gpus": [{"index": row[0], "model": row[1], "driver": row[2], "vram_mib": row[3]}
                 for row in csv.reader((gpu or "").splitlines(), skipinitialspace=True) if len(row) == 4],
    })


def _sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def _inventory(directory):
    entries = {}
    for path in sorted(directory.rglob("*")):
        if path.is_symlink():
            raise ValueError("Symlinks are unsupported in experiment evidence")
        if not path.is_file() or (path.name == "manifest.json" and path.parent == directory):
            continue
        relative = path.relative_to(directory).as_posix()
        entries[relative] = {"bytes": path.stat().st_size, "sha256": _sha256(path)}
    return entries


def _probe_media(path, *, video=False):
    fields = ("stream=codec_name,width,height,avg_frame_rate,start_time,duration:"
              "stream_side_data_list:stream_tags=rotate:format=duration")
    format_args = ["-format_whitelist", "mov,matroska"] if video else ["-f", "mjpeg"]
    response = _probe(["ffprobe", "-v", "error", "-protocol_whitelist", "file", *format_args,
                       "-select_streams", "V:0", "-show_entries", fields, "-of", "json", str(path)])
    if response is None:
        raise ValueError("Could not inspect media")
    document = json.loads(response)
    if len(document.get("streams", [])) != 1:
        raise ValueError("Could not identify the media stream")
    return document


def _training_dataset(directory, manifest):
    """Recreate the actual 1.1.5 data splits from the saved config and immutable inputs."""
    import yaml
    from nerfstudio.engine.trainer import TrainerConfig

    run = directory / TRAIN_RUN
    config = yaml.load((run / "config.yml").read_text(encoding="utf-8"), Loader=yaml.Loader)
    if not isinstance(config, TrainerConfig) or config.method_name != "splatfacto":
        raise ValueError("Expected a Worker-generated Splatfacto config")
    model = json.loads((directory / "colmap" / "summary.json").read_text(encoding="utf-8"))["selected_model"]
    candidate = Path(model)
    if (len(candidate.parts) != 2 or candidate.parts[0] != "sparse"
            or not candidate.parts[1].isdigit()):
        raise ValueError("Invalid selected COLMAP model")
    datamanager = config.pipeline.datamanager
    datamanager.data = directory
    datamanager.dataparser.data = directory
    datamanager.dataparser.images_path = Path("images")
    datamanager.dataparser.colmap_path = Path("colmap") / candidate
    parser = datamanager.dataparser.setup()
    settings = config.pipeline.model
    dataset = {
        "coordinate_convention": "Nerfstudio normalized world; camera-to-world uses OpenGL axes; PLY means use the same world",
        "colmap_model": datamanager.dataparser.colmap_path.as_posix(),
        "checkpoint_config": TRAIN_RUN.joinpath("config.yml").as_posix(),
        "dataparser_transforms": TRAIN_RUN.joinpath("dataparser_transforms.json").as_posix(),
        "eval_mode": datamanager.dataparser.eval_mode, "eval_interval": datamanager.dataparser.eval_interval,
        "dataparser_downscale_factor": datamanager.dataparser.downscale_factor,
        "train_resolution_schedule": {"num_downscales": settings.num_downscales,
                                      "resolution_schedule_steps": settings.resolution_schedule,
                                      "datamanager_scale": datamanager.camera_res_scale_factor},
        "settings": {"max_iterations": config.max_num_iterations, "seed": config.machine.seed,
                     "camera_optimizer": settings.camera_optimizer.mode,
                     "scale_regularization": settings.use_scale_regularization, "sh_degree": settings.sh_degree,
                     "background_color": settings.background_color, "steps_per_save": config.steps_per_save,
                     "steps_per_log": config.logging.steps_per_log,
                     "save_only_latest_checkpoint": config.save_only_latest_checkpoint},
    }
    for split in ("train", "val"):
        outputs = parser.get_dataparser_outputs(split=split)
        cameras = outputs.cameras
        dataset[split] = {
            "transform": outputs.dataparser_transform.tolist(), "scale": outputs.dataparser_scale,
            "frames": [
                {
                    "image": path.relative_to(directory).as_posix(),
                    "camera_to_world": cameras.camera_to_worlds[index].tolist(),
                    **{key: getattr(cameras, key)[index].item() for key in
                       ("fx", "fy", "cx", "cy", "width", "height", "camera_type")},
                    "distortion": cameras.distortion_params[index].tolist()
                    if cameras.distortion_params is not None else None,
                }
                for index, path in enumerate(outputs.image_filenames)
            ],
        }
    saved = json.loads((run / "dataparser_transforms.json").read_text(encoding="utf-8"))
    actual_train = dataset["train"]
    matches = all(
        math.isclose(actual, old, rel_tol=1e-6, abs_tol=1e-6)
        for actual_row, saved_row in zip(actual_train["transform"], saved["transform"], strict=True)
        for actual, old in zip(actual_row, saved_row, strict=True)
    )
    if not matches or not math.isclose(actual_train["scale"], saved["scale"], rel_tol=1e-6):
        raise ValueError("Recreated camera transforms differ from the training record")
    config.data = Path(".")
    datamanager.data = datamanager.dataparser.data = Path(".")
    config.output_dir = Path("training")
    config.load_dir = config.get_checkpoint_dir()
    config.load_step = manifest["settings"]["max_iterations"] - 1
    return dataset, yaml.dump(config)


def _training_metrics(directory, iterations):
    import numpy as np
    from tensorboard.backend.event_processing.event_accumulator import EventAccumulator
    import torch

    run = directory / TRAIN_RUN
    checkpoints = run / "nerfstudio_models"
    expected = [*range(5000, iterations, 5000), iterations - 1]
    missing = sorted({step for step in expected if not (checkpoints / f"step-{step:09d}.ckpt").is_file()})
    final_step = iterations - 1
    checkpoint_path = checkpoints / f"step-{final_step:09d}.ckpt"
    # The pinned trainer can store NumPy scheduler scalars alongside the tensor state.
    allowed = [codecs.encode, np.core.multiarray.scalar, np.dtype, type(np.dtype("float64")),
               type(np.dtype("float32")), type(np.dtype("int64"))]
    previous = list(torch.serialization.get_safe_globals())
    torch.serialization.add_safe_globals(allowed)
    try:
        checkpoint = torch.load(checkpoint_path, map_location="cpu", weights_only=True, mmap=True)
    finally:
        torch.serialization.clear_safe_globals()
        torch.serialization.add_safe_globals(previous)
    means = checkpoint["pipeline"]["_model.gauss_params.means"]
    if checkpoint["step"] != final_step or means.ndim != 2 or means.shape[1] != 3 or not len(means):
        raise ValueError("Final checkpoint does not contain the expected training state")
    ply = directory / "export" / "room.ply"
    with ply.open("rb") as file:
        header = file.read(16384).split(b"end_header\n", 1)[0]
    count = re.search(rb"(?m)^element vertex (\d+)$", header)
    if not count:
        raise ValueError("Final PLY vertex count is unavailable")

    events = EventAccumulator(str(run), size_guidance={"scalars": 0}).Reload()
    scalars = {}
    for tag in events.Tags()["scalars"]:
        if tag in {"Train Loss", "Train Metrics Dict/gaussian_count"} or tag.startswith("learning_rate/"):
            scalars[tag] = [[entry.step, entry.value if math.isfinite(entry.value) else None]
                            for entry in events.Scalars(tag)]
    return {
        "final_step": final_step, "final_checkpoint": checkpoint_path.relative_to(directory).as_posix(),
        "checkpoints_bytes": {path.name: path.stat().st_size for path in sorted(checkpoints.glob("step-*.ckpt"))},
        "missing_checkpoint_steps": missing, "checkpoint_gaussians": int(means.shape[0]),
        "ply_gaussians": int(count[1]), "tensorboard_scalars": scalars,
        "checkpoint_save_seconds": None,
        "timing_limit": "Nerfstudio trainer wall time includes checkpoint writing and logging",
    }


def collect(directory, expected_input_sha256=None, *, stopped=False):
    directory = directory.resolve()
    manifest_path = directory / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 1:
        raise ValueError("Unsupported experiment schema")
    expected_input_sha256 = expected_input_sha256 or manifest.get("expected_input_sha256")
    if not manifest.get("ended_at") and not stopped:
        raise ValueError("The run has not finalized; confirm it has stopped before collecting")
    if not manifest.get("ended_at") and manifest.get("service_status") == "in_progress":
        manifest["service_status"] = "unconfirmed"
        manifest["worker_status"] = "stopped_without_finalization"
    start = monotonic()
    missing = []
    sources = list((directory / "input").glob("source.*"))
    frames = sorted((directory / "images").glob("*.jpg"))
    observations = {}
    if len(sources) == 1:
        source = sources[0]
        observations["input"] = {"file": source.relative_to(directory).as_posix(), "sha256": _sha256(source)}
        try:
            observations["input"]["metadata"] = _probe_media(source, video=True)
        except (OSError, ValueError):
            missing.append("input_video_metadata")
        if expected_input_sha256 and expected_input_sha256 != observations["input"]["sha256"]:
            missing.append("input_sha256_match")
    else:
        missing.append("original_video")
    if frames:
        observations["frames"] = {"count": len(frames), "fps": manifest["settings"]["fps"]}
        try:
            observations["frames"]["first_image"] = _probe_media(frames[0])
        except (OSError, ValueError):
            missing.append("frame_dimensions")
    else:
        missing.append("extracted_images")
    for required in (
        "environment.json", "colmap/database.db", "colmap/summary.json", "registration-coverage.json",
        TRAIN_RUN / "config.yml", TRAIN_RUN / "dataparser_transforms.json", "export/room.ply",
        "logs/ffmpeg.log", "logs/colmap_feature_extraction.log", "logs/colmap_matching.log",
        "logs/colmap_mapping.log", "logs/training.log", "logs/export.log",
    ):
        if not (directory / required).is_file():
            missing.append(str(required))
    try:
        summary = json.loads((directory / "colmap" / "summary.json").read_text(encoding="utf-8"))
        for model in summary["models"]:
            for filename in ("cameras.bin", "images.bin", "points3D.bin"):
                relative = Path("colmap/sparse") / model / filename
                if not (directory / relative).is_file():
                    missing.append(relative.as_posix())
        if summary["input_images"] != len(frames):
            missing.append("all_extracted_images")
    except (OSError, ValueError, KeyError):
        missing.append("all_sparse_models")
    if not list((directory / TRAIN_RUN).glob("events.out.tfevents.*")):
        missing.append("tensorboard_events")
    if (directory / TRAIN_RUN / "config.yml").is_file():
        try:
            dataset, replay = _training_dataset(directory, manifest)
            write_json(directory / "training" / "dataset.json", dataset)
            (directory / "training" / "replay-config.yml").write_text(replay, encoding="utf-8")
        except Exception as error:
            missing.append("train_eval_dataset")
            observations["dataset_error"] = type(error).__name__
        try:
            metrics = _training_metrics(directory, manifest["settings"]["max_iterations"])
            write_json(directory / "training" / "metrics.json", metrics)
            if metrics["missing_checkpoint_steps"]:
                missing.append("periodic_checkpoints")
            if not metrics["tensorboard_scalars"].get("Train Metrics Dict/gaussian_count"):
                missing.append("tensorboard_gaussian_count")
        except Exception as error:
            missing.append("verified_final_checkpoint_or_training_metrics")
            observations["metrics_error"] = type(error).__name__
    if manifest["settings"]["profile"]:
        sample = directory / "profiling" / "gpu.csv"
        if not sample.is_file() or len(sample.read_bytes().splitlines()) < 2:
            missing.append("gpu_samples")
    journal = directory / "logs" / "worker.jsonl"
    if journal.is_file():
        manifest["events"] = []
        for line in journal.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                manifest["events"].append(json.loads(line))
            except json.JSONDecodeError:
                continue
        write_json(directory / "stage-timing.json", [
            event for event in manifest["events"] if "seconds" in event
        ])
    failures = {"unavailable", "incomplete"}
    if any(event["stage"] in {"artifact_storage", "log"} and event["status"] in failures
           for event in manifest.get("events", [])):
        missing.append("artifact_or_log_write")
    artifacts = _inventory(directory)
    manifest.update(
        evidence_status="incomplete" if missing else "collected",
        evidence_missing=sorted(set(missing)),
        expected_input_sha256=expected_input_sha256,
        observations=observations,
        artifacts=artifacts,
        artifact_bytes=sum(item["bytes"] for item in artifacts.values()),
        collected_at=utc_now(),
        collection_seconds=round(monotonic() - start, 6),
    )
    write_json(manifest_path, manifest)
    return manifest


def verify(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 1 or not isinstance(manifest.get("artifacts"), dict):
        raise ValueError("Collect the experiment before verifying it")
    if _inventory(directory) != manifest["artifacts"]:
        raise ValueError("The experiment file list, byte sizes or SHA-256 values differ")
    return manifest["evidence_status"]
