#!/usr/bin/env bash
set -euo pipefail

export MAX_JOBS=${MAX_JOBS:-2}
python --version
nvcc --version
ffmpeg -version | sed -n '1p'
ffprobe -version | sed -n '1p'
colmap -h | sed -n '1,4p'
ns-train splatfacto --help >/dev/null
ns-export gaussian-splat --help >/dev/null
python -m bangpick_worker build-3d-scene --help

# Exercise both video extraction paths, then GPU feature extraction.
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
ffmpeg -hide_banner -loglevel error -f lavfi -i 'testsrc2=size=320x240:rate=24' \
    -t 1 -c:v libx264 -pix_fmt yuv420p -threads 1 "$scratch/sample.mp4"
python - "$scratch" <<'PY'
from pathlib import Path
import sys

from bangpick_worker.preprocess import extract_fixed_frames, extract_frames

root = Path(sys.argv[1])
video = root / "sample.mp4"
if extract_frames(video, root / "dynamic") <= 0:
    raise SystemExit("Dynamic extraction did not produce any frames.")
if extract_fixed_frames(video, root / "fixed") != 6:
    raise SystemExit("Expected six frames from the one-second fixed 6 FPS sample.")
PY

mkdir "$scratch/images"
ffmpeg -hide_banner -loglevel error -f lavfi -i 'testsrc2=size=320x240:rate=2' \
    -frames:v 2 -threads 1 "$scratch/images/%03d.jpg"
colmap feature_extractor --database_path "$scratch/features.db" \
    --image_path "$scratch/images" --ImageReader.single_camera 1 --SiftExtraction.use_gpu 1
colmap exhaustive_matcher --database_path "$scratch/features.db" --SiftMatching.use_gpu 1

python - "$scratch/features.db" <<'PY'
from importlib.metadata import version
import sqlite3
import sys

import torch
from gsplat import rasterization

with sqlite3.connect(sys.argv[1]) as database:
    if database.execute("SELECT count(*) FROM keypoints WHERE rows > 0").fetchone()[0] != 2:
        raise SystemExit("Expected keypoints in both synthetic frames.")

means = torch.tensor([[0.0, 0.0, 2.0]], device="cuda", requires_grad=True)
image, _, _ = rasterization(
    means=means,
    quats=torch.tensor([[1.0, 0.0, 0.0, 0.0]], device="cuda"),
    scales=torch.full((1, 3), 0.1, device="cuda"),
    opacities=torch.full((1,), 0.8, device="cuda"),
    colors=torch.ones((1, 3), device="cuda"),
    viewmats=torch.eye(4, device="cuda").unsqueeze(0),
    Ks=torch.tensor([[[16.0, 0.0, 8.0], [0.0, 16.0, 8.0], [0.0, 0.0, 1.0]]], device="cuda"),
    width=16,
    height=16,
    packed=False,
)
image.sum().backward()
if not image.isfinite().all() or image.max().item() <= 0 or not means.grad.isfinite().all():
    raise SystemExit("gsplat CUDA rasterization or gradient check failed.")

for package in ("torch", "torchvision", "numpy", "nerfstudio", "gsplat"):
    print(f"{package}=={version(package)}")
print("COLMAP GPU features and gsplat CUDA rasterization passed.")
PY
