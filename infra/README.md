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

[`Dockerfile.runpod`](../gpu-worker/Dockerfile.runpod)은 [독립 실행 실험](../docs/experiments/0011-runpod-standalone-reconstruction.md#기준-환경)에서 로컬 GPU로 검증한 Ubuntu 22.04 기준 이미지를 사용합니다. Worker 패키지와 FFmpeg, CUDA 지원 COLMAP, Nerfstudio, gsplat CUDA 확장을 이미지에 설치합니다. COLMAP과 gsplat의 기본 컴파일 대상은 연산 능력 7.5 RTX 2060 SUPER와 8.9 RTX 4090입니다. 다른 GPU를 대상으로 빌드할 때는 기준 PyTorch·CUDA가 그 GPU를 지원하는지 확인한 뒤 `--build-arg 'CUDA_ARCHITECTURES=86;89'`처럼 지정합니다. 패키지 버전 목록은 이미지의 `/opt/bangpick-runtime/python-packages.txt`에 있습니다.

저장소 루트에서 빌드합니다. 빌드에는 GPU가 필요 없고, 마지막 명령의 CUDA 점검에 GPU가 필요합니다.

```sh
docker build --platform linux/amd64 -f gpu-worker/Dockerfile.runpod -t bangpick-worker:runpod-local gpu-worker
docker run --rm bangpick-worker:runpod-local --help
docker run --rm --gpus 1 --entrypoint bash bangpick-worker:runpod-local /app/runpod/check.sh
```

Runpod Pod에서는 레지스트리에 올린 이미지의 태그 또는 다이제스트를 지정하고 GPU 1개를 할당합니다. Docker 시작 명령을 비우면 이미지가 `work-loop` 하나를 실행합니다. 환경변수로 `BANGPICK_API_URL`과 `BANGPICK_MEDIA_WORKER_TOKEN`을 전달하고, `/workspace`에 영속 볼륨을 연결합니다. Worker는 `/workspace/bangpick-worker`에 점유 기록과 처리 파일을 보존합니다. 수동 명령을 같은 Pod에서 실행할 때도 이 경로를 사용합니다. [Runpod Pod 템플릿](https://docs.runpod.io/pods/templates/overview) · [Worker 설정](../gpu-worker/README.md#gpu-worker)
