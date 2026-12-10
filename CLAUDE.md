# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

공통 작업 규칙(한국어 응답, 커밋·푸시·PR은 사용자가 직접 수행, 문서 책임 분리, 리뷰 기준, 도메인 원칙)은 아래 AGENTS.md를 따른다. 이 파일은 명령과 구조 요약만 담는다. 상세·최신 내용은 링크된 담당 문서가 우선한다.

@AGENTS.md

## 명령

| 영역 | 위치 | 명령 |
| --- | --- | --- |
| 프론트 | `frontend/` | `npm ci` · `npm run dev`(:8088, `/api`→:8080 프록시) · `npm run lint`(oxlint) · `npm run build`(`tsc -b && vite build`) |
| 백엔드 | `backend/` | `./mvnw verify` · `./mvnw spring-boot:run` · 단일 테스트 `./mvnw -Dtest=MediaTransferTests test` (메서드: `-Dtest='MediaTransferTests#메서드명'`) |
| Worker | `gpu-worker/` | `python -m venv .venv && .venv/bin/python -m pip install -e .` · 테스트는 표준 `unittest`(pytest 의존성 없음): `.venv/bin/python -m unittest discover -s tests` · 단일: `.venv/bin/python -m unittest tests.test_cli.DownloadNextTests` |
| 로컬 전체 | 저장소 루트 | `docker compose up --build -d`(web·backend·MySQL) · `docker compose config` · Worker 이미지: `docker compose -f infra/compose.worker.yaml run --build --rm worker --help` |

- 백엔드 개별 실행은 루트 `.env`를 자동으로 읽지 않는다. `set -a; source ./.env; set +a` 후 실행한다. health: `http://127.0.0.1:8080/api/actuator/health`.
- `./mvnw verify`는 H2 기반이다. 환경변수가 없으면 건너뛰는 선택 테스트가 있다.
  - `MediaQueueMySqlConcurrencyTests`, `MediaQueueMySqlRecoveryTests`: 일회용 MySQL의 `bangpick_queue_test` DB와 `BANGPICK_QUEUE_TEST_MYSQL_*` 필요. 개발·공유 DB를 지정하지 않는다. 절차는 [backend/README.md](backend/README.md#mysql-작업-대기열-테스트).
  - `MediaWorkerLocalFlowTests`: `BANGPICK_WORKER_E2E_PYTHON`(Python 3.11+)으로 실제 Worker CLI와 백엔드 API를 연결한다.
- Worker의 실제 영상 재구성 테스트(`test_process_next.py`)는 `BANGPICK_RUN_GPU_TEST=1`, `BANGPICK_TEST_VIDEO`, `BANGPICK_TEST_WORK_DIR`가 있어야 실행되고, 없으면 건너뛴다. PATH에서 `ffmpeg`, `colmap`, `ns-train`, `ns-export`를 찾을 수 있는 GPU 환경이 필요하다. 기본 Worker 이미지(`gpu-worker/Dockerfile`, `infra/compose.worker.yaml`)에는 이 도구들이 없고, [Runpod Worker 이미지](infra/README.md#runpod-worker-이미지)(`gpu-worker/Dockerfile.runpod`)에 들어 있다. 재현 예시는 [실험 0003](docs/experiments/0003-worker-queue-local-video.md)에 있다.
- Google 로그인(`BANGPICK_AUTH_ENABLED`)과 OCI 전송(`BANGPICK_MEDIA_ENABLED`)은 기본 꺼져 있다. 변수 목록은 `.env.example`과 [backend/README.md](backend/README.md)에 있다. Compose는 OCI 변수를 백엔드 컨테이너에 넘기지 않으므로, OCI 전송은 `.env`를 불러온 뒤 Maven으로 백엔드를 실행해 확인한다.
- frontend 개발에 GPU 의존성을 설치하지 않는다. Worker 전송·감시 기능과 테스트에는 GPU가 필요 없다.
- 팀원이 Windows도 사용한다. Windows에서는 `mvnw.cmd`와 `.venv\Scripts\python.exe -m bangpick_worker`를 쓴다. 명령을 문서에 추가할 때 OS 차이를 확인한다.
- Worker 작업 폴더는 관례상 `outputs/worker`(Git 제외)를 쓴다. 영상·PLY·`lease` 파일을 커밋하지 않는다.
- 다이어그램은 `docs/diagrams/*.puml`(PlantUML)이 원본이다. 새 그림도 PlantUML로 만든다. 원본을 수정하면 저장소 루트에서 `sh docs/diagrams/render.sh`(PlantUML·Graphviz 필요)를 실행해 PNG를 다시 만들고, 이미지에 폐기 예정 문법 경고가 찍히지 않았는지 확인한다. 상세는 [docs/diagrams/README.md](docs/diagrams/README.md). 새 실험 기록은 `docs/experiments/template.md`를 복사해 다음 번호로 만든다.

## 구조 요약

자세한 설계는 [docs/architecture.md](docs/architecture.md), 구현·검증 상태는 [docs/development.md](docs/development.md), API 계약은 [contracts/README.md](contracts/README.md)에 있다.

- **파일 본문은 백엔드를 거치지 않는다.** 백엔드는 MySQL에 객체 키만 저장하고, 요청 시점에 객체 단위 임시 URL(OCI PAR)을 발급·회수한다. 브라우저와 Worker가 OCI와 직접 `PUT`/`GET`한다. 키 형식: `inputs/<jobId>/source.<ext>`, `outputs/<jobId>/<resultId>/room.ply`(같은 접두사의 선택 충돌 파일 `room.collision.glb`·장면 메타데이터 `room.meta.json`), `photos/<listingId>/<photoId>.<jpg|webp>`.
- **백엔드 media 패키지 경계** (`backend/src/main/java/io/bangpick/backend/media/`): `MediaController`(HTTP) → `MediaJobs`(소유권·점유 확인, 상태 전환, 트랜잭션) → `MediaJobRepository`(SQL, `FOR UPDATE SKIP LOCKED` 행 잠금) / `MediaStorage` 인터페이스 ← `OciMediaStorage`(OCI SDK와 예외 변환을 여기에만 둔다). 인증은 `auth/`(Google OAuth 세션·CSRF, `members.role` 기반 관리자 확인). 매물은 `listing/`이 맡고(로그인 활성 시만), `media`는 `ListingLink` 인터페이스만 정의해 매물 구현에 의존하지 않는다. `listing`은 `ListingMedia`로만 작업 목록·결과 읽기 URL을 받는다.
- **작업 상태와 점유(lease)**: 업로드 확인 → `QUEUED` → Worker `claim-next`가 `PROCESSING`과 lease ID를 발급 → heartbeat로 만료를 연장하고 결과 업로드·완료 보고 → `RESULT_READY`. 입력·처리 실패 보고는 30초·60초 뒤 재시도, 최대 3회 후 `FAILED`. 만료된 `PROCESSING`은 자동으로 재점유하지 않는다. 운영자가 이전 실행이 중단됐음을 확인하고 별도 복구 토큰으로 `recover-expired`를 호출해야 한다. 모든 Worker 호출은 Worker 토큰과 현재 lease ID로 검증한다. 상태 전환을 바꿀 때는 중복 요청과 이전·만료 lease를 거부하는지 확인한다.
- **DB 스키마**는 Flyway(`backend/src/main/resources/db/migration/V*.sql`)로 관리한다. 이미 적용된 버전 파일은 수정하지 않고 새 버전을 추가한다. 기존 데이터의 승격은 `MediaQueueMigrationTests`가 다룬다.
- **Worker** (`gpu-worker/src/bangpick_worker/`): 전송·감시와 로컬 재구성 명령을 제공하는 Python CLI다. 동적 전처리에 NumPy·OpenCV를 사용하며, 현재 최상단 import 구조에서는 전송 명령에도 두 의존성이 필요하다. 의존성은 `gpu-worker/pyproject.toml`에서 관리하고 `pip install -e .`로 함께 설치한다. `__main__.py`에 명령 정의와 흐름, `transfers.py`에 백엔드 API·OCI 전송, `supervisor.py`에 처리 명령 실행·60초 heartbeat·작업 디렉터리 파일 잠금이 있다. `process-next`/`work-loop`는 `--` 뒤 처리 명령을 `<work-dir>/<jobId>`에서 실행하고 `BANGPICK_INPUT_VIDEO`·`BANGPICK_OUTPUT_PLY`(lease별 `attempts/<leaseId>/room.ply`)를 넘긴다. 실제 재구성은 `build-3d-scene` 하위 명령이 담당한다: `preprocess.py`(ffmpeg 프레임 추출) → `colmap_poses.py`(COLMAP, 등록 이미지가 100장 미만이거나 20% 미만이면 `INSUFFICIENT_REGISTERED_IMAGES`로 중단) → `train_3dgs.py`(Nerfstudio Splatfacto로 학습하고 PLY로 내보낸 뒤 가우시안 속성 검사, 장면 메타데이터 생성) → `collision_mesh.py`(SplatTransform으로 충돌 GLB 생성). 장면 메타데이터(`up`·`startCamera`·`floor`)는 `scene_metadata.py`, 바닥 평면 추정은 `floor_plane.py`. 결과는 PLY → GLB → 메타데이터 순서로 업로드한다. 처리 명령과 Worker 사이의 인터페이스는 [contracts/README.md](contracts/README.md#로컬-처리-명령-인터페이스)에 있다. 상태가 불확실한 오류(응답 유실 등)는 확인된 실패로 보고하지 않고 중단한다.
- **프론트** (`frontend/src/`): `app/`(React Router 라우트·Provider), `lib/api/`(`/api` 공통 요청·CSRF), `auth/`(로그인 세션), `media/`(업로드·작업 조회 API와 훅), `viewer/`(Spark + Three.js 투어 뷰어: PLY와 충돌 GLB, WASD·오르빗·가상 조이패드, `three-mesh-bvh` 충돌), `listings/`(방문자 매물 API·훅, 카카오맵 `ListingMap`과 공통 SDK 로더 `kakao.ts`, 3D 투어 오버레이, `owner/`에 등록자 API·훅·정보 입력·영상·검수 화면 조각), `pages/`(라우트 화면: 소개 `home/`, 지도, 매물 상세, 등록자 `owner/`, 관리자 `admin/`), `components/ui/`(shadcn/ui), `mocks/`(`VITE_API_MOCK=1`일 때만 켜는 MSW), `dev/`(Vite 개발 서버의 `/_dev` 전용 페이지로, 빌드에서 제외된다). 서버 상태는 TanStack Query로 관리한다. 스타일 기준은 루트 `DESIGN.md`이고 토큰은 `src/index.css`에 있다. 방문자 지도는 `/map`(카카오맵 키 `VITE_KAKAO_MAP_APP_KEY`, 없으면 목록만 표시), 등록자 화면은 `/my/listings`이며, 관리자 매물 관리는 `/admin/listings`다. 경로 표는 [frontend/README.md](frontend/README.md#화면-구조). 선택 이유는 [결정 0008](docs/decisions/0008-frontend-foundation.md).
- 운영 배포는 서버용 Compose(`infra/compose.deploy.yaml`)와 `main` CI 성공 후 실행되는 `.github/workflows/deploy.yml`(Tailscale·Windows 서버)로 한다. 절차는 [infra/README.md](infra/README.md#서버용-compose). 초기 GPU 배포는 GPU 서버마다 `work-loop` 하나와 고정 `--work-dir /work`를 쓴다([결정 0007](docs/decisions/0007-single-gpu-worker.md)). 백엔드 전역 GPU 동시 실행 제한은 구현되지 않았다.
