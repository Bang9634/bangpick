# 0015 — Runpod 독립 재구성 환경

- 날짜: 2026-12-04 (KST)
- 상태: 완료 (로컬 GPU 점검, Runpod 실영상 PLY 생성 및 렌더링)
- 증거: Runpod 기준 이미지를 사용한 로컬 Linux 컨테이너와 Runpod RTX 4090 Pod 직접 실행
- 기준 코드: `17cc62f`의 `build-3d-scene`

## 목적과 판정 기준

Runpod GPU Pod에서 `build-3d-scene --matching exhaustive`를 실행한다. 승인된 영상으로 FFmpeg 프레임 추출, COLMAP 카메라 추정, Nerfstudio 학습과 내보내기를 마쳐 Worker의 가우시안 PLY 검사를 통과하면 실험 성공으로 기록한다. 입력 영상은 실행 시 제공한다. 합성 이미지 GPU 점검은 이 실험의 사전 검증이다.

## 기준 환경

| 항목 | 설치 기준 |
| --- | --- |
| 기본 이미지 | `runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04`의 `sha256:61a4aafb0094cd773f11eefa378929d5a687bd775febeb78eac62fc824141fb5` |
| 운영체제·GPU | Ubuntu 22.04 x86-64, CUDA 12.4와 PyTorch 2.4 바이너리를 지원하는 GPU 한 개 |
| Python·CUDA | Python 3.11.10, CUDA 툴킷 12.4.1(`nvcc` 12.4.131), PyTorch `2.4.1+cu124`, torchvision `0.19.1+cu124` |
| 재구성 도구 | COLMAP 3.11.1(CUDA 지원, 현재 GPU의 연산 능력으로 컴파일), Nerfstudio 1.1.5, gsplat 1.4.0, NumPy 1.26.4 |
| FFmpeg | Ubuntu 22.04 패키지 `7:4.4.2-0ubuntu0.22.04.1` |

Runpod의 이미지 태그는 `2.4.0`이며 이미지 안의 PyTorch 버전은 `2.4.1`이다. 설치 스크립트는 실제 버전을 확인하고 CUDA 연산을 실행해 GPU 호환성을 검사한다. 점검이 끝나면 기준 이미지에 더해 Python 가상 환경에 설치된 패키지 버전을 작업 디렉터리의 `python-packages.txt`에 저장한다. [Runpod PyTorch 2.4 안내](https://www.runpod.io/articles/guides/pytorch-2-4-cuda-12-4) · [PyTorch 배포 명령](https://pytorch.org/get-started/previous-versions/#v241) · [COLMAP 3.11.1 빌드 환경](https://github.com/colmap/colmap/blob/3.11.1/docker/Dockerfile) · [Nerfstudio 1.1.5 의존성](https://github.com/nerfstudio-project/nerfstudio/blob/v1.1.5/pyproject.toml)

## 기준 이미지 실행 방법

이 절차는 위 기준 코드에 해당합니다. 당시 작업 사본에서 설치·실행 명령을 사용합니다. 현재 Worker의 동적 전처리 런타임은 [RunPod Worker 이미지](../../infra/README.md#runpod-worker-이미지), 고정 6 FPS 경로를 쓰는 서비스 실험은 [B00](0016-runpod-service-b00.md)에 있습니다.

1. 로컬 Docker에서 같은 기준 이미지를 검증할 때는 저장소 루트에서 아래 PowerShell 명령을 실행한다. 설치는 컨테이너에서 이루어진다. 로컬 GPU 한 개를 전달하고 저장소는 읽기 전용으로 연결한다.

   ```powershell
   $bangpickBaseImage = 'runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04@sha256:61a4aafb0094cd773f11eefa378929d5a687bd775febeb78eac62fc824141fb5'
   docker run --rm --gpus 1 --mount "type=bind,source=$((Get-Location).Path),target=/repo,readonly" `
     --entrypoint bash $bangpickBaseImage /repo/gpu-worker/runpod/setup.sh
   ```

2. Runpod에서는 같은 이미지의 Pod에 저장소 작업 사본을 복사하고, 저장소 루트에서 실행한다. [설치 스크립트](../../gpu-worker/runpod/setup.sh)는 컨테이너 루트 권한으로 패키지를 설치하고 `/workspace/bangpick-runtime`에 Python 환경과 COLMAP을 준비한다. [환경 점검](../../gpu-worker/runpod/check.sh)은 FFmpeg 합성 이미지 생성, COLMAP GPU 특징점 추출·매칭, Nerfstudio CLI 로딩, gsplat CUDA 렌더링·역전파를 실행한다.

   ```bash
   bash gpu-worker/runpod/setup.sh
   ```

## 공통 재구성 명령

저장소 루트에서 실행한다. 기준 이미지의 기본 설치 경로는 `/workspace/bangpick-runtime`이다. Ubuntu 24.04 Pod에서 아래 설치 절차를 따랐다면 같은 셸에 설정된 `runtime_dir`를 사용한다. 승인된 MP4를 지정하면 새 출력 디렉터리에 결과가 생성된다.

```bash
runtime_dir=${runtime_dir:-/workspace/bangpick-runtime}
source "$runtime_dir/.venv/bin/activate"
export PATH="$runtime_dir/colmap/bin:$PATH"
export PYTHONPATH="$PWD/gpu-worker/src"
export BANGPICK_INPUT_VIDEO=/workspace/inputs/approved-room.mp4
run_dir=$(mktemp -d /workspace/bangpick-run.XXXXXX)
export BANGPICK_OUTPUT_PLY="$run_dir/room.ply"
time python -m bangpick_worker build-3d-scene --matching exhaustive &&
    cat "$run_dir/colmap/summary.json" &&
    stat -c '%s bytes' "$BANGPICK_OUTPUT_PLY" &&
    sha256sum "$BANGPICK_OUTPUT_PLY"
```

## 결과와 한계

- 로컬 Linux 컨테이너에서 설치부터 GPU 점검까지 종료 코드 `0`으로 완료했다. 최초 실행은 패키지 설치, COLMAP 빌드, gsplat CUDA 확장 빌드를 포함해 약 36분 걸렸다.
- FFmpeg 패키지 버전을 고정한 뒤 같은 로컬 컨테이너에서 설치를 다시 실행했다. 기존 COLMAP·gsplat 빌드를 재사용했고, GPU 점검과 Python 패키지 목록 생성이 종료 코드 `0`으로 끝났다.
- FFmpeg가 320×240 합성 프레임 2장을 만들었다. COLMAP 로그에서 CUDA SIFT 추출기와 매처가 실행됐고 각 프레임에서 특징점 173개와 206개가 나왔다. Nerfstudio의 학습·내보내기 CLI를 로드했으며, gsplat에서 합성 가우시안 한 점의 CUDA 렌더링과 역전파를 확인했다.
- 기존 Worker 테스트는 46개 중 45개 통과했고, 영상과 GPU가 필요한 선택 테스트 1개는 건너뛰었다.

## Runpod 실영상 검증

### 성공한 버전 조합

| 항목 | 실영상 테스트에서 확인한 버전 |
| --- | --- |
| Pod·GPU | Ubuntu 24.04.5 LTS x86-64, RTX 4090 한 개(연산 능력 8.9), NVIDIA 드라이버 595.112.07 |
| Python·컴파일러 | Python 3.11.18, GCC 13.3.0, CUDA 툴킷 12.8(`nvcc` 12.8.93) |
| 학습 라이브러리 | PyTorch `2.4.1+cu124`, torchvision `0.19.1+cu124`, NumPy 1.26.4, Nerfstudio 1.1.5, gsplat 1.4.0 |
| 전처리·카메라 추정 | FFmpeg `6.1.1-3ubuntu5`, COLMAP 3.11.1(`682ea9ac4020a143047758739259b3ff04dabe8d`, CUDA 빌드) |

PyTorch의 CUDA 런타임은 12.4이며, COLMAP과 gsplat CUDA 확장 컴파일에는 Pod의 CUDA 12.8 툴킷을 사용했다. `check.sh`는 CUDA 특징점 추출·매칭과 gsplat 렌더링·역전파까지 종료 코드 `0`으로 통과했다.

### Ubuntu 24.04 Pod에서 재현

표의 CUDA 개발 툴킷, Python 3.11, FFmpeg와 `uv`가 있는 Pod에 저장소 작업 사본을 복사한다. 아래는 실제 사용한 환경 준비 명령을 저장소 루트에서 Pod의 루트 권한으로 실행하도록 정리한 것이다. Ubuntu 22.04용 `setup.sh`는 위의 기준 이미지 절차에서 사용한다.

```bash
set -e
export CUDA_HOME=/usr/local/cuda-12.8
export PATH="$CUDA_HOME/bin:$PATH"
runtime_dir=$(mktemp -d /workspace/bangpick-runtime.XXXXXX)
export UV_CACHE_DIR="$runtime_dir/uv-cache"

nvidia-smi --query-gpu=name,driver_version --format=csv
nvcc --version
/usr/bin/python3.11 --version
ffmpeg -version | sed -n '1p'
uv venv --python /usr/bin/python3.11 "$runtime_dir/.venv"
uv pip install --python "$runtime_dir/.venv/bin/python" \
    --index-url https://download.pytorch.org/whl/cu124 \
    'torch==2.4.1+cu124' 'torchvision==0.19.1+cu124'
printf '%s\n' 'torch==2.4.1+cu124' 'torchvision==0.19.1+cu124' > "$runtime_dir/constraints.txt"
uv pip install --python "$runtime_dir/.venv/bin/python" \
    --constraint "$runtime_dir/constraints.txt" \
    'numpy==1.26.4' 'nerfstudio==1.1.5' 'gsplat==1.4.0'
uv pip freeze --python "$runtime_dir/.venv/bin/python" > "$runtime_dir/python-packages.txt"

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
    build-essential cmake git ninja-build \
    libboost-graph-dev libboost-program-options-dev libboost-system-dev \
    libcgal-dev libceres-dev libeigen3-dev libflann-dev libfreeimage-dev \
    libglew-dev libgoogle-glog-dev liblz4-dev libmetis-dev libsqlite3-dev
git clone --branch 3.11.1 --depth 1 https://github.com/colmap/colmap.git "$runtime_dir/colmap-src"
test "$(git -C "$runtime_dir/colmap-src" rev-parse HEAD)" = 682ea9ac4020a143047758739259b3ff04dabe8d
cmake -S "$runtime_dir/colmap-src" -B "$runtime_dir/colmap-build" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$runtime_dir/colmap" \
    -DCUDA_ENABLED=ON -DCMAKE_CUDA_ARCHITECTURES=89 \
    -DGUI_ENABLED=OFF -DOPENGL_ENABLED=OFF -DIPO_ENABLED=OFF
cmake --build "$runtime_dir/colmap-build" --parallel 10
cmake --install "$runtime_dir/colmap-build"

source "$runtime_dir/.venv/bin/activate"
export PATH="$runtime_dir/colmap/bin:$PATH"
export PYTHONPATH="$PWD/gpu-worker/src"
export TORCH_EXTENSIONS_DIR="$runtime_dir/torch-extensions"
export TORCH_CUDA_ARCH_LIST=8.9
export MAX_JOBS=4
bash gpu-worker/runpod/check.sh
```

점검이 통과하면 같은 셸에서 [공통 재구성 명령](#공통-재구성-명령)을 실행한다.

### 실영상 결과

2026-12-04 KST에 입력 ZIP의 실내 이동 촬영 영상 1개를 선택했다. 입력은 141.21초 HEVC MP4(저장 해상도 1920×1080, 회전 적용 후 1080×1920)이며, 로컬 원본과 SSH로 전송한 영상의 SHA-256은 `e306ffaad7a47ac635ce5baf0ef89fbe3c9ea14cd18eb4e565d7b08bf2be0a3e`로 일치했다.

| 단계 | 직접 확인한 결과 |
| --- | --- |
| FFmpeg | 6 FPS JPG 847장 추출 |
| COLMAP 전수 매칭 | 모델 2개, 각각 3장과 456장 등록 |
| 선택 모델 | `sparse/1`, 456/847장(53.8%), 희소 3D 점 22,691개 |
| 가장 긴 연속 미등록 구간 | 프레임 587~733, 원본 기준 약 97.7~122.2초 |
| 학습 및 내보내기 | Splatfacto 20,000스텝, Worker의 PLY 검사 통과, CLI 종료 코드 `0` |
| 처리 시간 | 프레임 추출부터 PLY 내보내기까지 10분 27초. 환경 설치·점검과 파일 전송 제외 |
| 최종 PLY | 가우시안 788,187개, 195,471,969바이트(약 186.4 MiB) |

결과의 SHA-256은 `7d7689471b96f2ddf8077bcd693bb0c4d1448af7af378289e74c690a07298b6a`다. 내보낸 PLY를 gsplat으로 다시 읽고 학습에서 제외한 등록 시점 5개에서 입력 프레임과 비교했다. 약 61.5초의 옷걸이·선반과 약 131.2초의 침대 주변은 구분할 수 있었다. 약 19초의 조리대 주변과 현관 바닥 일부는 경계가 뭉개졌다.

이번 실행은 영상 1개를 대상으로 했다. 다른 영상의 등록률, 등록이 끊긴 구간의 연속 이동 품질, 웹 뷰어 탐색 및 백엔드·OCI 전송은 검증 범위에 포함하지 않았다.
