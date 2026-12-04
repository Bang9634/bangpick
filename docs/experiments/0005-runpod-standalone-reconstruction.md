# 0005 — Runpod 독립 재구성 환경

- 날짜: 2026-12-04 (KST)
- 상태: 로컬 GPU 점검 통과, Runpod 실행 대기
- 증거: Runpod 기준 이미지를 사용한 로컬 Linux 컨테이너 직접 실행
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

## 실행 방법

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

3. 승인된 영상을 준비한 뒤 새 출력 디렉터리에서 처리한다. 처리 명령의 종료 코드와 `colmap/summary.json`, 최종 `room.ply`의 크기·해시를 기록한다.

   ```bash
   source /workspace/bangpick-runtime/.venv/bin/activate
   export PATH="/workspace/bangpick-runtime/colmap/bin:$PATH"
   export PYTHONPATH="$PWD/gpu-worker/src"
   export BANGPICK_INPUT_VIDEO=/workspace/inputs/approved-room.mp4
   run_dir=$(mktemp -d /workspace/bangpick-run.XXXXXX)
   export BANGPICK_OUTPUT_PLY="$run_dir/room.ply"
   time python -m bangpick_worker build-3d-scene --matching exhaustive
   sha256sum "$BANGPICK_OUTPUT_PLY"
   ```

## 결과와 한계

- 로컬 Linux 컨테이너에서 설치부터 GPU 점검까지 종료 코드 `0`으로 완료했다. 최초 실행은 패키지 설치, COLMAP 빌드, gsplat CUDA 확장 빌드를 포함해 약 36분 걸렸다.
- FFmpeg 패키지 버전을 고정한 뒤 같은 로컬 컨테이너에서 설치를 다시 실행했다. 기존 COLMAP·gsplat 빌드를 재사용했고, GPU 점검과 Python 패키지 목록 생성이 종료 코드 `0`으로 끝났다.
- FFmpeg가 320×240 합성 프레임 2장을 만들었다. COLMAP 로그에서 CUDA SIFT 추출기와 매처가 실행됐고 각 프레임에서 특징점 173개와 206개가 나왔다. Nerfstudio의 학습·내보내기 CLI를 로드했으며, gsplat에서 합성 가우시안 한 점의 CUDA 렌더링과 역전파를 확인했다.
- 기존 Worker 테스트는 46개 중 45개 통과했고, 영상과 GPU가 필요한 선택 테스트 1개는 건너뛰었다.
- Runpod GPU에서 동일 환경을 확인하고 승인된 영상으로 COLMAP 카메라 추정, 장면 학습, 최종 PLY 생성까지 확인하는 단계가 남아 있다.
