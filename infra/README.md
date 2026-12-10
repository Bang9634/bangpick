# 인프라 초기 설정

루트 `compose.yaml`은 로컬에서 frontend·backend·MySQL을 실행합니다. 루트 Compose만으로는 외부 공개·TLS·Oracle 버킷 설정을 포함하지 않으며, 운영 서버는 [서버용 Compose](#서버용-compose)를 겹치고 [Windows 자동 배포](#windows-자동-배포)로 갱신합니다. 로컬 포트는 루프백에만 바인딩합니다.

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

## 서버용 Compose

서버에서는 루트 `compose.yaml`에 `infra/compose.deploy.yaml`을 겹칩니다. MySQL과 Spring Boot는 Compose 네트워크에서 연결하고, 호스트의 `127.0.0.1:8088`에 바인딩한 프론트 Nginx가 `/api/`를 백엔드로 전달합니다. HTTPS 프록시나 터널은 이 루프백 포트를 대상으로 삼습니다. 컨테이너는 호스트 재부팅 뒤 다시 시작하며 DB는 Compose 볼륨에 보존합니다.

저장소 루트에 `.oci` 디렉터리를 만들거나 `BANGPICK_OCI_HOST_DIR`에 서버의 별도 디렉터리를 지정합니다. 미디어를 켜는 경우 그 디렉터리에 `config`와 서명 키를 준비하고, 프로필의 `key_file`에는 `/run/bangpick/oci/` 아래의 컨테이너 경로를 적습니다. 설정과 키는 백엔드 컨테이너의 `app` 사용자에게 읽기 권한을 주고 마운트는 읽기 전용으로 유지합니다. 서버 환경변수에 DB 비밀번호와 필요한 미디어 설정을 넣습니다. [OCI 설정과 권한](../backend/README.md#oci-파일-전송-개발-환경)

```sh
docker compose -f compose.yaml -f infra/compose.deploy.yaml config --quiet
docker compose -f compose.yaml -f infra/compose.deploy.yaml up --build -d --wait
curl -fsS http://127.0.0.1:8088/api/actuator/health
```

백엔드 컨테이너만 교체한 경우 Nginx가 새 컨테이너 주소를 조회하도록 프론트를 재시작한 뒤 상태를 확인합니다. `WEB_PORT`를 바꿨다면 프록시와 상태 확인에도 같은 포트를 사용합니다.

Google 로그인을 사용할 때는 `BANGPICK_WEB_ORIGIN`에 브라우저가 여는 HTTPS 주소를 사용하고, Google OAuth에 같은 주소의 `/api/login/oauth2/code/google`을 등록합니다. 카카오 지도도 브라우저가 여는 주소를 Web 플랫폼에 등록해야 합니다. [Google 로그인](../backend/README.md#google-로그인-개발-환경) · [카카오 지도](../frontend/README.md#방문자-지도)

### 운영 환경변수와 GPU 연결

Windows에서는 `%LOCALAPPDATA%\bangpick-deploy\compose.env`를 배포 계정으로 편집합니다. 배포 스크립트가 매번 이 파일을 읽습니다. 기존 MySQL 볼륨을 계속 쓸 경우 `DB_PASSWORD`와 `MYSQL_ROOT_PASSWORD`는 해당 DB에 설정된 값과 맞춥니다.

| 기능 | 서버에 설정할 값 |
| --- | --- |
| Google 로그인과 매물 API | `BANGPICK_AUTH_ENABLED=true`, `BANGPICK_WEB_ORIGIN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| 카카오 지도 | `VITE_KAKAO_MAP_APP_KEY`. 프론트 이미지를 빌드할 때 반영됩니다. |
| 영상과 투어 | OCI `config`·서명 키와 `OCI_NAMESPACE`, `OCI_BUCKET`, `OCI_REGION`, `OCI_CONFIG_PROFILE`, `BANGPICK_MEDIA_WORKER_TOKEN`을 준비한 뒤 `BANGPICK_MEDIA_ENABLED=true`로 설정합니다. |

GPU Worker의 비공개 실행 환경에는 `BANGPICK_API_URL=https://<배포 호스트>/api`와 서버와 같은 `BANGPICK_MEDIA_WORKER_TOKEN`을 설정합니다. 별도 GPU PC나 Runpod Pod에서 HTTPS로 백엔드에 접속해 작업을 가져오고, 파일은 발급받은 임시 URL로 OCI와 직접 전송합니다. 작업 디렉터리는 영속 볼륨에 둡니다. 첫 연결 검증은 영상 하나가 `QUEUED`에서 `RESULT_READY`까지 전환되고 소유자가 결과를 미리 볼 수 있는지 확인합니다. [학습 이미지와 Worker 실행](#runpod-worker-이미지) · [전송 계약](../contracts/README.md#영상ply-전송)

### Windows 자동 배포

Windows OpenSSH와 Docker Desktop의 Linux 엔진을 배포 계정에서 사용합니다. 체크아웃은 `%LOCALAPPDATA%\bangpick-deploy\source`, 서버 환경 파일은 같은 상위 폴더의 `compose.env`에 둡니다. `infra/deploy.ps1`은 공개 이미지 다운로드에 배포 전용 Docker CLI 설정을 사용하고 `dockerDesktopLinuxEngine` 파이프에 연결합니다. Windows 대화형 세션의 자격 증명 저장소는 SSH 세션에서 사용할 수 없어 분리했습니다. 스크립트는 이미지를 빌드하고 컨테이너를 기동한 뒤 프론트 프록시를 통해 API 상태를 확인합니다. Docker Desktop 자체가 실행 중이어야 합니다.

공개 HTTPS에는 서버의 프론트 루프백 포트를 향하는 Cloudflare Tunnel을 사용합니다. SSH는 Tailscale을 통해 접속합니다. [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/) · [Windows OpenSSH](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh-overview)

GitHub Actions의 [Deploy 워크플로](../.github/workflows/deploy.yml)는 `main`의 push CI가 성공한 뒤 실행됩니다. 서버의 `main`이 CI에서 검증한 커밋과 다르면 최신 CI 실행에 배포를 맡깁니다. GitHub `production` 환경에는 다음 값을 설정합니다.

| 이름 | 종류 | 값 |
| --- | --- | --- |
| `TS_OAUTH_CLIENT_ID`, `TS_AUDIENCE` | Variables | 이 저장소의 배포 워크플로용 Tailscale OIDC 클라이언트 ID와 대상 값 |
| `DEPLOY_HOST`, `DEPLOY_USER` | Variables | 서버의 Tailscale 주소와 Windows OpenSSH 계정 |
| `DEPLOY_KNOWN_HOSTS` | Variable | 서버 측 지문과 대조한 SSH 호스트 공개키 한 줄 |
| `DEPLOY_SSH_KEY` | Secret | 자동 배포 전용 SSH 개인키. 공개키는 Windows 배포 계정에 등록 |

서버에 `infra/invoke-ci.ps1`을 `%LOCALAPPDATA%\bangpick-deploy\invoke-ci.ps1`로 복사합니다. 자동 배포 전용 공개키의 `authorized_keys` 항목에 `restrict,command="powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File C:/<배포 경로>/invoke-ci.ps1"`을 붙입니다. 이 명령은 전달받은 SHA를 검증하고 현재 `main`과 일치할 때 서버 체크아웃을 fast-forward한 뒤 배포 스크립트를 실행합니다. 수동 접속에 쓰는 공개키는 별도 항목으로 둡니다.

Tailscale에서 OIDC 신뢰 대상을 이 저장소의 `production` 배포로 제한하고 `tag:bangpick-deploy`에서 대상 서버의 TCP 22만 허용합니다. [Tailscale OIDC 설정](https://tailscale.com/docs/features/workload-identity-federation)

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
