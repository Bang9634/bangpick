#!/usr/bin/env bash
set -euo pipefail

worker_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
runtime_dir=${1:-/workspace/bangpick-runtime}
build_architectures=${2:-}
colmap_commit=682ea9ac4020a143047758739259b3ff04dabe8d
ffmpeg_version=7.1.6
ffmpeg_sha256=d1406dea139dba8b99409d78222272fe25fe30cc5dad7e11c70874f45e4ed17f

. /etc/os-release
if [[ $ID != ubuntu || $VERSION_ID != 22.04 || $(uname -m) != x86_64 || $EUID != 0 ]]; then
    echo 'Run this script as root inside the Ubuntu 22.04 x86-64 Runpod PyTorch container.' >&2
    exit 1
fi

if [[ -z $build_architectures ]]; then
    nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv
elif [[ ! $build_architectures =~ ^[0-9]{2}(\;[0-9]{2})*$ ]]; then
    echo 'Use a semicolon-separated list of CUDA architectures, such as 75;89.' >&2
    exit 1
fi
nvcc_version=$(nvcc --version)
if [[ $nvcc_version != *'release 12.4,'* ]]; then
    echo 'The CUDA 12.4 compiler is required.' >&2
    exit 1
fi

cuda_arch=$(python3.11 - "$build_architectures" <<'PY'
import sys

import torch
import torchvision

if (torch.__version__, torchvision.__version__, torch.version.cuda) != (
    "2.4.1+cu124", "0.19.1+cu124", "12.4"
):
    raise SystemExit(f"Expected torch 2.4.1 and torchvision 0.19.1 (CUDA 12.4), got "
                     f"{torch.__version__}, {torchvision.__version__}, CUDA {torch.version.cuda}.")
if sys.argv[1]:
    print(sys.argv[1])
    raise SystemExit(0)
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
    build-essential cmake curl git libx264-dev nasm ninja-build xz-utils \
    libboost-graph-dev libboost-program-options-dev libboost-system-dev \
    libcgal-dev libceres-dev libeigen3-dev libflann-dev libfreeimage-dev \
    libglew-dev libgoogle-glog-dev liblz4-dev libmetis-dev libsqlite3-dev libusb-1.0-0

ffmpeg_work_dir=${BANGPICK_FFMPEG_BUILD_DIR:-$runtime_dir}
mkdir -p -- "$ffmpeg_work_dir"
ffmpeg_archive="$ffmpeg_work_dir/ffmpeg-$ffmpeg_version.tar.xz"
if ! printf '%s  %s\n' "$ffmpeg_sha256" "$ffmpeg_archive" | sha256sum --check --status; then
    curl -fsSL --retry 3 "https://ffmpeg.org/releases/ffmpeg-$ffmpeg_version.tar.xz" -o "$ffmpeg_archive"
    printf '%s  %s\n' "$ffmpeg_sha256" "$ffmpeg_archive" | sha256sum --check
fi
tar -xJf "$ffmpeg_archive" -C "$ffmpeg_work_dir"
(
    cd -- "$ffmpeg_work_dir/ffmpeg-$ffmpeg_version"
    ./configure --prefix="$runtime_dir/ffmpeg" \
        --disable-autodetect --disable-debug --disable-doc --disable-ffplay \
        --enable-gpl --enable-libx264
    make -j "${FFMPEG_MAX_JOBS:-${MAX_JOBS:-2}}"
    make install
)

python3.11 -m venv --system-site-packages "$runtime_dir/.venv"
. "$runtime_dir/.venv/bin/activate"
python -m pip install \
    'torch==2.4.1+cu124' 'torchvision==0.19.1+cu124' 'numpy==1.26.4' \
    'nerfstudio==1.1.5' 'gsplat==1.4.0'

colmap_work_dir=${BANGPICK_COLMAP_BUILD_DIR:-$runtime_dir}
source_dir="$colmap_work_dir/colmap-src"
build_dir="$colmap_work_dir/colmap-build"
mkdir -p -- "$colmap_work_dir"
if [[ ! -e $source_dir ]]; then
    git clone --branch 3.11.1 --depth 1 https://github.com/colmap/colmap.git "$source_dir"
fi
if [[ $(git -C "$source_dir" rev-parse HEAD) != "$colmap_commit" ]]; then
    echo 'The COLMAP source directory must be at the pinned 3.11.1 commit.' >&2
    exit 1
fi
cmake -S "$source_dir" -B "$build_dir" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$runtime_dir/colmap" \
    -DCUDA_ENABLED=ON -DCMAKE_CUDA_ARCHITECTURES="$cuda_arch" \
    -DGUI_ENABLED=OFF -DOPENGL_ENABLED=OFF -DIPO_ENABLED=OFF
cmake --build "$build_dir" --parallel "${MAX_JOBS:-2}"
cmake --install "$build_dir"

export PATH="$runtime_dir/colmap/bin:$runtime_dir/ffmpeg/bin:$PATH"
export PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$worker_dir/src"
if [[ -z $build_architectures ]]; then
    bash "$worker_dir/runpod/check.sh"
fi
python -m pip freeze --local > "$runtime_dir/python-packages.txt"
