"""Validate the opt-in Worker settings before claiming or training."""

from dataclasses import asdict, dataclass, fields
import json
import math
from pathlib import Path
import re
from uuid import UUID


class ExperimentConfigError(ValueError):
    pass


@dataclass(frozen=True)
class ExperimentSettings:
    root: str
    job_id: str | None = None
    matching: str | None = None
    fps: int = 6
    jpeg_quality: int = 2
    single_camera: bool = True
    camera_model: str | None = None
    sift_max_num_features: int | None = None
    sift_peak_threshold: float | None = None
    max_num_matches: int = 12_000
    max_iterations: int = 20_000
    downscale_factor: int = 1
    seed: int | None = None
    camera_optimizer: str | None = None
    scale_regularization: bool | None = None
    densify_grad_thresh: float | None = None
    densify_size_thresh: float | None = None
    stop_split_at: int | None = None
    cull_alpha_thresh: float | None = None
    cull_scale_thresh: float | None = None
    profile: bool = True
    preserve_artifacts: bool = True
    min_free_mib: int = 0

    @classmethod
    def load(cls, path: Path):
        try:
            settings = cls.parse(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, json.JSONDecodeError):
            raise ExperimentConfigError("Cannot read the experiment JSON") from None
        values = asdict(settings)
        values["root"] = str((path.resolve().parent / settings.root).resolve())
        return cls(**values)

    @classmethod
    def parse(cls, values):
        if not isinstance(values, dict) or values.keys() - {field.name for field in fields(cls)}:
            raise ExperimentConfigError("Unknown experiment setting or invalid JSON object")
        root = values.get("root")
        if not isinstance(root, str) or not root.strip() or "\x00" in root:
            raise ExperimentConfigError("A valid experiment root is required")
        settings = cls(**values)
        for name, minimum, maximum in (
            ("fps", 1, None), ("jpeg_quality", 2, 31), ("max_num_matches", 1, None),
            ("max_iterations", 1, None), ("downscale_factor", 1, None),
            ("min_free_mib", 0, None), ("sift_max_num_features", 1, None),
            ("seed", 0, 2**32 - 1), ("stop_split_at", 0, None),
        ):
            value = getattr(settings, name)
            if value is None and name in {"sift_max_num_features", "seed", "stop_split_at"}:
                continue
            if type(value) is not int or value < minimum or (maximum is not None and value > maximum):
                raise ExperimentConfigError(f"Invalid integer setting {name}")
        for name in ("sift_peak_threshold", "densify_grad_thresh", "densify_size_thresh",
                     "cull_alpha_thresh", "cull_scale_thresh"):
            value = getattr(settings, name)
            if value is not None and (
                type(value) not in (int, float) or not 0 < value <= 1e6
                or not math.isfinite(value) or (name == "cull_alpha_thresh" and value > 1)
            ):
                raise ExperimentConfigError(f"Invalid numeric setting {name}")
        for name in ("single_camera", "profile", "preserve_artifacts", "scale_regularization"):
            value = getattr(settings, name)
            if type(value) is not bool and not (name == "scale_regularization" and value is None):
                raise ExperimentConfigError(f"Invalid boolean setting {name}")
        if settings.matching not in (None, "sequential", "exhaustive"):
            raise ExperimentConfigError("Invalid matching setting")
        if settings.camera_optimizer not in (None, "off", "SO3xR3", "SE3"):
            raise ExperimentConfigError("Invalid camera_optimizer setting")
        if settings.camera_model is not None and (
            not isinstance(settings.camera_model, str) or not re.fullmatch(r"[A-Z0-9_]+", settings.camera_model)
        ):
            raise ExperimentConfigError("Invalid camera_model setting")
        if settings.job_id is not None:
            try:
                if str(UUID(settings.job_id)) != settings.job_id:
                    raise ValueError
            except (ValueError, AttributeError, TypeError):
                raise ExperimentConfigError("job_id must be a canonical UUID") from None
        return settings

    def training_options(self):
        return {
            flag: value for flag, value in {
                "--machine.seed": self.seed,
                "--pipeline.model.camera-optimizer.mode": self.camera_optimizer,
                "--pipeline.model.use-scale-regularization": self.scale_regularization,
                "--pipeline.model.densify-grad-thresh": self.densify_grad_thresh,
                "--pipeline.model.densify-size-thresh": self.densify_size_thresh,
                "--pipeline.model.stop-split-at": self.stop_split_at,
                "--pipeline.model.cull-alpha-thresh": self.cull_alpha_thresh,
                "--pipeline.model.cull-scale-thresh": self.cull_scale_thresh,
            }.items() if value is not None
        }


def resolve_matching(backend_present, backend, explicit, configured):
    for source, value, present in (
        ("backend", backend, backend_present), ("cli", explicit, explicit is not None),
        ("experiment", configured, configured is not None), ("default", "exhaustive", True),
    ):
        if present:
            if value not in ("sequential", "exhaustive"):
                raise ExperimentConfigError("COLMAP matching must be sequential or exhaustive")
            return {"effective": value, "source": source, "backend": backend if backend_present else None,
                    "backend_present": backend_present, "cli": explicit, "experiment": configured}


def processor_matching(command):
    """A queue placeholder expresses fallback. An actual value expresses a CLI override."""
    result = None
    for index, argument in enumerate(command):
        if argument == "--matching" and index + 1 < len(command):
            result = command[index + 1]
        elif argument.startswith("--matching="):
            result = argument.partition("=")[2]
    return None if result == "{matching}" else result
