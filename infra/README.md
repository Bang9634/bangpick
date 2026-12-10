# 인프라 초기 설정

루트 `compose.yaml`은 로컬에서 frontend·backend·MySQL을 실행합니다. 외부 공개·TLS·Oracle 버킷·운영 배포 자동화는 포함하지 않습니다. 로컬 포트는 루프백에만 바인딩합니다.

필요한 Docker 환경은 [개발 안내](../docs/development.md#필요한-환경과-의존성)를 참고합니다. 이 문서는 Compose 명령·포트·환경변수·볼륨 설정을 담당합니다. 장비 배치와 처리 책임은 [시스템 설계](../docs/architecture.md)에 있습니다.

## 로컬 웹·DB

처음 환경을 준비할 때만 예제를 복사하고 두 비밀번호를 변경합니다. 기존 `.env`를 덮어쓰지 않습니다.

```sh
cp .env.example .env
```

환경을 준비한 뒤 실행합니다.

```sh
docker compose up --build -d
docker compose ps
docker compose down
```

명령은 저장소 루트에서 실행합니다. `docker compose down`은 DB 볼륨을 유지합니다. `down -v`는 DB 데이터를 삭제하므로 초기화가 필요한 경우에만 사용합니다. 비밀번호는 최초 DB 초기화에 사용되므로 기존 볼륨이 있는 상태에서 .env만 바꾼다고 DB 비밀번호가 변경되지는 않습니다.

| 대상 | 기본 접근 위치 |
| --- | --- |
| 웹 | `http://localhost:8088` |
| 백엔드 전체 상태 | `http://localhost:8080/api/actuator/health` |
| 웹 서버의 API 프록시 | `http://localhost:8088/api/actuator/health` |
| MySQL | `127.0.0.1:13306`, 컨테이너 내부 포트는 3306 |

호스트 포트는 `.env`로 변경할 수 있습니다. 이 구성은 로컬 개발용이며 외부 공개 배포 설정이 아닙니다.

## 환경변수

루트 `.env.example`은 공유 예시, `.env`는 Git에서 제외된 실제 로컬 값입니다. Compose는 루트 `.env`를 읽지만 개별 Maven/JVM 실행이 자동으로 읽지는 않습니다.

| 변수 | 적용 범위·용도 |
| --- | --- |
| DB_NAME | Compose가 생성할 로컬 DB 이름 |
| DB_USERNAME | Compose의 앱용 DB 사용자·백엔드 연결 사용자 |
| DB_PASSWORD | 앱용 DB 비밀번호. 실제 값은 공유하지 않음 |
| MYSQL_ROOT_PASSWORD | 최초 DB 초기화용 관리자 비밀번호 |
| WEB_PORT / API_PORT / DB_PORT | 호스트의 localhost 바인딩 포트 |
| DB_URL | 백엔드 개별 실행용 JDBC URL. Compose에서는 서비스명 `db` 기준으로 구성 |

실제 적용값과 기본값은 `compose.yaml`·`.env.example`·백엔드 `application.properties`를 확인합니다. Vite 개발 서버를 쓰면서 API 포트를 바꾸면 프론트 프록시 대상도 조정해야 합니다. 개별 실행 방법은 [프론트엔드](../frontend/README.md)·[백엔드](../backend/README.md) 안내를 참고합니다.

## Worker 컨테이너

전송 명령은 GPU 없이 사용할 수 있습니다. 이 예시는 컨테이너 패키징과 명령 도움말만 확인합니다. 실제 전송은 [Worker 안내](../gpu-worker/README.md)의 환경변수와 작업 인자가 필요하고, 로컬에서는 호스트에서 실행하는 편이 간단합니다.

```sh
docker compose -f infra/compose.worker.yaml run --build --rm worker --help
```

Linux NVIDIA GPU 장비에서 GPU 할당 설정을 추가하는 명령은 다음과 같습니다.

```sh
docker compose -f infra/compose.worker.yaml -f infra/compose.worker.gpu.yaml run --build --rm worker --help
```

GPU override는 전송용 이미지에 GPU를 할당합니다. 호스트에는 NVIDIA 드라이버와 Container Toolkit이 필요합니다. 학습 환경을 포함한 이미지는 [Runpod Worker 이미지](#runpod-worker-이미지)를 사용합니다.

현재 `worker-work` 볼륨을 `/work`에 연결합니다. 보존해야 하는 작업 파일은 컨테이너의 임시 쓰기 계층에만 두지 않습니다. 로컬 작업 공간의 정리와 원본 영상의 서버 보관 정책은 별개입니다.

초기 단일 GPU 배포에서는 GPU 서버마다 `work-loop` 프로세스를 **하나만** 실행하고 `--work-dir /work`를 고정합니다. 수동 처리·업로드 명령도 같은 `/work` 볼륨을 사용해야 기존 파일 잠금을 공유합니다. Compose의 `worker-work` 볼륨은 그 경로를 보존하지만, 현재 이미지는 실제 학습 명령을 포함하지 않고 Compose에도 `work-loop` 실행 명령이 설정돼 있지 않습니다. 실제 프로세서가 연결되기 전에는 이 구성을 학습 서비스로 기동할 수 없습니다. `docker compose run`을 여러 번 호출하거나 다른 작업 디렉터리를 지정하면 인스턴스가 늘어날 수 있으므로 배포 시 실행 수를 별도로 관리합니다. [선택 이유와 잠금 범위](../docs/decisions/0007-single-gpu-worker.md)를 참고하세요.

## Runpod Worker 이미지

[`Dockerfile.runpod`](../gpu-worker/Dockerfile.runpod)은 [독립 실행 실험](../docs/experiments/0015-runpod-standalone-reconstruction.md#기준-환경)에서 로컬 GPU로 검증한 Ubuntu 22.04 기준 이미지를 사용합니다. Worker 패키지와 FFmpeg 7.1.6, CUDA 지원 COLMAP, Nerfstudio, gsplat CUDA 확장을 이미지에 설치합니다. FFmpeg는 공식 소스 배포본의 SHA-256을 검사하고 `ffmpeg`와 `ffprobe`를 함께 빌드합니다. COLMAP과 gsplat의 기본 컴파일 대상은 연산 능력 7.5 RTX 2060 SUPER와 8.9 RTX 4090입니다. 다른 GPU를 대상으로 빌드할 때는 기준 PyTorch·CUDA가 그 GPU를 지원하는지 확인한 뒤 `--build-arg 'CUDA_ARCHITECTURES=86;89'`처럼 지정합니다. 패키지 버전 목록은 이미지의 `/opt/bangpick-runtime/python-packages.txt`에 있습니다. [FFmpeg 공식 배포본](https://ffmpeg.org/releases/)

저장소 루트에서 빌드합니다. 빌드에는 GPU가 필요 없고, 마지막 명령의 CUDA 점검에 GPU가 필요합니다.

```sh
docker build --platform linux/amd64 -f gpu-worker/Dockerfile.runpod -t bangpick-worker:runpod-local gpu-worker
docker run --rm bangpick-worker:runpod-local --help
docker run --rm --gpus 1 --entrypoint bash bangpick-worker:runpod-local /app/runpod/check.sh
```

Runpod Pod에서는 레지스트리에 올린 이미지의 태그 또는 다이제스트를 지정하고 GPU 1개를 할당합니다. Docker 시작 명령을 비우면 이미지가 `work-loop` 하나를 실행합니다. 환경변수로 `BANGPICK_API_URL`과 `BANGPICK_MEDIA_WORKER_TOKEN`을 전달하고, `/workspace`에 영속 볼륨을 연결합니다. Worker는 `/workspace/bangpick-worker`에 점유 기록과 처리 파일을 보존합니다. 수동 명령을 같은 Pod에서 실행할 때도 이 경로를 사용합니다. [Runpod Pod 템플릿](https://docs.runpod.io/pods/templates/overview) · [Worker 설정](../gpu-worker/README.md#gpu-worker)

### B00 실행 전 확인과 회수

1. 승인된 원본의 SHA-256을 계산합니다. Historical Baseline과 같은 영상을 쓸 경우 [실험 0015의 SHA-256](../docs/experiments/0015-runpod-standalone-reconstruction.md#실영상-결과)과 대조합니다.
2. P0 반영 소스에서 이미지를 빌드하고 이미지의 OCI 다이제스트를 확인합니다. `BANGPICK_IMAGE_DIGEST`, `BANGPICK_SOURCE_REVISION`, `BANGPICK_SOURCE_DIRTY=true|false`를 실행 환경에 전달합니다. Worker는 실제 Python 소스의 SHA-256과 설치 패키지 목록도 저장합니다. 이미지 점검 명령으로 COLMAP CUDA와 gsplat를 확인합니다. 첫 학습의 LPIPS 모델 가중치 초기화에 필요한 캐시 또는 다운로드 경로도 확인합니다.
3. Work와 실험 디렉터리를 비공개 영속 볼륨에 둡니다. 원본, 전체 JPG, DB·Sparse 모델, 주기 체크포인트, TensorBoard, PLY와 회수 공간을 계산합니다. 하드링크 미지원 볼륨은 원본과 PLY 복사본의 공간을 포함합니다.
4. 다른 대기 작업이 없는 개발 큐에서 Worker 한 개를 사용합니다. [실험 설정과 단건 실행 명령](../gpu-worker/README.md#b00-instrumented-baseline)에 테스트 Job ID를 지정합니다. 업로드 제한 256 MiB, `RESULT_READY`와 소유자 뷰어 렌더링을 확인합니다. 권한 있는 결과 다운로드의 SHA-256을 수집 Manifest의 PLY 해시와 대조합니다.
5. 작업 종료 후 `experiment-collect`와 `experiment-verify`를 실행합니다. 실험 Attempt 디렉터리만 SSH나 승인된 비공개 저장소로 회수합니다. 작업 디렉터리에는 Lease가 있으므로 회수 범위를 Attempt 디렉터리로 지정합니다. 수신본에도 `experiment-verify`를 실행해 파일 목록·크기·SHA-256을 대조한 뒤 Pod를 삭제합니다. 압축 파일을 전송한 경우 압축 파일 SHA-256도 출발지와 수신지에서 대조합니다.

대여 단가, Pod 사용 시작·종료와 과금 시간은 RunPod의 해당 실행 기록을 보존합니다.

#### 최신 템플릿에서 기존 학습 런타임 사용

RTX 4090을 최신 템플릿으로 빌렸다면 컨테이너의 기본 Python·PyTorch와 별도로 B00 환경을 구성할 수 있습니다. `Dockerfile.runpod`은 Ubuntu 22.04·CUDA 12.4 이미지 전용이며, `runpod/setup.sh`는 Ubuntu 버전과 Python 3.11의 PyTorch·torchvision 버전을 검사합니다. Ubuntu 24.04 템플릿에서는 [독립 실험의 런타임 구성 절차](../docs/experiments/0015-runpod-standalone-reconstruction.md#ubuntu-2404-pod에서-재현)를 참고하고, B00에 사용한 실제 CUDA 컴파일러·빌드 리비전을 Manifest와 함께 기록합니다.

| 선택 | 설치 및 검증 범위 |
| --- | --- |
| **A · 기존 학습 런타임 유지** | Python 3.11 가상환경, PyTorch `2.4.1+cu124`, torchvision `0.19.1+cu124`, NumPy 1.26.4, Nerfstudio 1.1.5. CUDA 12.4 툴킷을 별도 경로에 설치하고 그 경로로 COLMAP 3.11.1과 고정 gsplat Git 리비전을 빌드합니다. |
| **B · 2.8.0으로 업그레이드** | Python 3.11, torch `2.8.0+cu128`, torchvision `0.23.0+cu128`. 빌드 스크립트의 버전 검사와 확장 빌드를 다시 검증해야 합니다. PyTorch 2.6부터 `torch.load` 기본값이 바뀌었으므로 Nerfstudio 1.1.5의 체크포인트 복원·PLY export·렌더링도 검증해야 합니다. |

A에서는 `CUDA_HOME`, `PATH`, 빌드 시 `CMAKE_CUDA_COMPILER`가 같은 별도 툴킷을 가리키는지 확인합니다. `nvidia-smi`의 드라이버 정보, `nvcc --version`의 컴파일러 버전, `torch.version.cuda`의 PyTorch 런타임을 각각 확인합니다. `runpod/check.sh`를 해당 가상환경에서 실행해 CUDA 특징점 추출·매칭과 gsplat forward/backward를 확인합니다. [PyTorch 공식 버전 조합](https://pytorch.org/get-started/previous-versions/) · [체크포인트 로드 기본값 변경](https://pytorch.org/blog/pytorch2-6/) · [Nerfstudio 1.1.5 체크포인트 로더](https://github.com/nerfstudio-project/nerfstudio/blob/v1.1.5/nerfstudio/utils/eval_utils.py)

백엔드가 로컬의 `127.0.0.1:8080`에서 실행되는 경우 로컬 셸에서 다음 역방향 터널을 유지합니다. API는 SSH로 연결하고, 파일은 브라우저와 Worker가 각자 OCI에 HTTPS로 전송합니다.

```sh
ssh -NT -o ExitOnForwardFailure=yes \
  -R 127.0.0.1:18080:127.0.0.1:8080 -p "$POD_SSH_PORT" "root@$POD_HOST"
```

Pod에서는 `BANGPICK_API_URL=http://127.0.0.1:18080/api`를 사용하고 `curl --fail "$BANGPICK_API_URL/actuator/health"`로 확인합니다. 개발 웹의 `/_dev/media`에서 영상 업로드 후 **저장 확인**을 눌러 `QUEUED`와 Job ID를 확인합니다. Worker 실행 후 같은 Job의 **PLY 미리보기**에서 실제 렌더링을 확인합니다. 사용자 터미널을 닫아도 작업이 지속되도록 Worker는 Pod의 `tmux`에서 실행하고, API SSH 터널은 결과 보고까지 유지합니다.
