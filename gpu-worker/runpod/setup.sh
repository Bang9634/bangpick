#!/usr/bin/env bash
set -euo pipefail

worker_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
runtime_dir=${1:-/workspace/bangpick-runtime}
colmap_commit=682ea9ac4020a143047758739259b3ff04dabe8d
ffmpeg_version=7:4.4.2-0ubuntu0.22.04.1

. /etc/os-release
if [[ $ID != ubuntu || $VERSION_ID != 22.04 || $(uname -m) != x86_64 || $EUID != 0 ]]; then
    echo 'Run this script as root inside the Ubuntu 22.04 x86-64 Runpod PyTorch container.' >&2
    exit 1
fi

nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv
nvcc_version=$(nvcc --version)
if [[ $nvcc_version != *'release 12.4,'* ]]; then
    echo 'The CUDA 12.4 compiler is required.' >&2
    exit 1
fi

cuda_arch=$(python3.11 - <<'PY'
import torch
import torchvision

if (torch.__version__, torchvision.__version__, torch.version.cuda) != (
    "2.4.1+cu124", "0.19.1+cu124", "12.4"
):
    raise SystemExit(f"Expected torch 2.4.1 and torchvision 0.19.1 (CUDA 12.4), got "
                     f"{torch.__version__}, {torchvision.__version__}, CUDA {torch.version.cuda}.")
if torch.cuda.device_count() != 1:
    raise SystemExit("Exactly one visible GPU is required for this experiment.")
torch.ones(1, device="cuda").add_(1)
torch.cuda.synchronize()
major, minor = torch.cuda.get_device_capability()
print(f"{major}{minor}")
PY
)

mkdir -p -- "$runtime_dir"
runtime_dir=$(cd -- "$runtime_dir" && pwd)
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
    build-essential cmake "ffmpeg=$ffmpeg_version" git ninja-build \
    libboost-graph-dev libboost-program-options-dev libboost-system-dev \
    libcgal-dev libceres-dev libeigen3-dev libflann-dev libfreeimage-dev \
    libglew-dev libgoogle-glog-dev liblz4-dev libmetis-dev libsqlite3-dev

python3.11 -m venv --system-site-packages "$runtime_dir/.venv"
. "$runtime_dir/.venv/bin/activate"
python -m pip install \
    'torch==2.4.1+cu124' 'torchvision==0.19.1+cu124' 'numpy==1.26.4' \
    'nerfstudio==1.1.5' 'gsplat==1.4.0'

source_dir="$runtime_dir/colmap-src"
if [[ ! -e $source_dir ]]; then
    git clone --branch 3.11.1 --depth 1 https://github.com/colmap/colmap.git "$source_dir"
fi
if [[ $(git -C "$source_dir" rev-parse HEAD) != "$colmap_commit" ]]; then
    echo 'The COLMAP source directory must be at the pinned 3.11.1 commit.' >&2
    exit 1
fi
cmake -S "$source_dir" -B "$runtime_dir/colmap-build" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$runtime_dir/colmap" \
    -DCUDA_ENABLED=ON -DCMAKE_CUDA_ARCHITECTURES="$cuda_arch" \
    -DGUI_ENABLED=OFF -DOPENGL_ENABLED=OFF -DIPO_ENABLED=OFF
cmake --build "$runtime_dir/colmap-build" --parallel "${MAX_JOBS:-2}"
cmake --install "$runtime_dir/colmap-build"

export PATH="$runtime_dir/colmap/bin:$PATH"
export PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$worker_dir/src"
bash "$worker_dir/runpod/check.sh"
python -m pip freeze --local > "$runtime_dir/python-packages.txt"
