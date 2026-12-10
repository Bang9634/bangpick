# 서비스 간 계약

기본 경로는 `/api`입니다. `GET /api/actuator/health`는 DB 연결 상태를 포함하며 `/api/actuator/health/liveness`는 생존 확인 경로입니다.

## 회원 세션과 관리자 API

브라우저는 `/api/auth/options`가 제공하는 `loginPath`로 이동해 Google 로그인을 시작합니다. 이 절대 URL은 `BANGPICK_WEB_ORIGIN`과 `/api/oauth2/authorization/google`을 합친 주소입니다. Google 인증을 마친 브라우저는 같은 웹 주소의 콜백으로 돌아옵니다. 브라우저는 API 요청에 세션 쿠키를 사용하고, 상태를 바꾸는 요청에는 `/api/auth/csrf`에서 받은 토큰을 지정된 헤더에 추가합니다.

| HTTP·경로 | 접근 권한 | 성공 응답 |
| --- | --- | --- |
| `GET /api/auth/options` | 누구나 | `{loginPath}` · 절대 URL 또는 로그인 비활성화 시 `null` |
| `GET /api/me` | 로그인한 회원 | `{id, displayName, role}` · 역할은 `USER` 또는 `ADMIN` |
| `GET /api/auth/csrf` | 로그인한 회원 | `{headerName, token}` |
| `POST /api/auth/logout` | 세션의 CSRF 토큰 필요 | `204` |
| `GET /api/admin/access` | 관리자 | `204` |

관리자 API는 `/api/admin/**` 아래에 두며 백엔드가 요청 시점의 DB 역할을 확인합니다. 세션 없이 관리자 조회 시 `401`, 일반 회원이 접근하거나 필요한 CSRF 검증에 실패하면 `403`입니다.

## 영상·PLY 전송

파일 본문은 브라우저·Worker와 오브젝트 스토리지 사이에서 직접 전송됩니다. 백엔드는 상태·소유자를 기록하고 지정한 객체에 대한 임시 접근을 발급합니다. 이 기능의 [개발 환경 설정](../backend/README.md#oci-파일-전송-개발-환경)은 별도로 켜야 합니다.

API 호출 순서와 파일이 이동하는 방향은 [OCI 전송 흐름도](../docs/architecture.md#oci-영상ply-전송)에 있습니다.

브라우저 API는 회원 세션으로 인증하고 작업의 소유자 ID를 확인합니다. Google 로그인을 끈 로컬 환경에서는 브라우저의 개발 토큰을 공통 개발 소유자로 처리합니다. 내부 Worker API는 별도의 `Authorization: Bearer <token>`을 받고, 작업 점유 후에는 `leaseId`도 검증합니다. 만료 작업의 수동 복구에는 선택적으로 설정하는 별도 운영자 토큰이 필요합니다. 세션 쿠키와 토큰은 스토리지 요청에 전달하지 않습니다.

| 호출자 | HTTP·경로 | 요청 JSON | 성공 응답 |
| --- | --- | --- | --- |
| 브라우저 | `POST /api/media/jobs` | `{contentType, sizeBytes}` | `{jobId, transfer}` |
| 브라우저 | `POST /api/media/jobs/{jobId}/input-complete` | 본문 없음 | `{jobId, status}` |
| 브라우저 | `GET /api/media/jobs/{jobId}` | 본문 없음 | `{jobId, status, errorCode, attemptCount, retryAvailableAt}` |
| 브라우저 | `POST /api/media/jobs/{jobId}/preview` | 본문 없음 | `{url, method, expiresAt, sizeBytes, collision, metadata}` |
| Worker | `POST /api/internal/media/jobs/claim-next` | 본문 없음 | `{jobId, leaseId, leaseExpiresAt}` 또는 대기 작업이 없으면 `204 No Content` |
| Worker | `POST /api/internal/media/jobs/{jobId}/claim` | `{leaseId: null}` 또는 기존 `leaseId` | `{leaseId, leaseExpiresAt, extension, transfer}` |
| Worker | `POST /api/internal/media/jobs/{jobId}/input-failed` | `{leaseId, retryable}` | `{jobId, status}` (`QUEUED` 또는 `FAILED`) |
| Worker | `POST /api/internal/media/jobs/{jobId}/processing-failed` | `{leaseId, retryable: false, code?}`, 등록 기준 미달 시 장수·매칭 정보 추가 | `{jobId, status}` (`FAILED`) |
| 운영자 | `POST /api/internal/media/jobs/{jobId}/recover-expired` | `{leaseId, previousExecutionStopped: true, retryable}` | `{jobId, status}` (`QUEUED` 또는 `FAILED`) |
| Worker | `POST /api/internal/media/jobs/{jobId}/heartbeat` | `{leaseId}` | `{leaseExpiresAt}` |
| Worker | `POST /api/internal/media/jobs/{jobId}/result-upload` | `{leaseId, sizeBytes}` | `transfer` |
| Worker | `POST /api/internal/media/jobs/{jobId}/collision-upload` | `{leaseId, sizeBytes}` | `transfer` |
| Worker | `POST /api/internal/media/jobs/{jobId}/metadata-upload` | `{leaseId, sizeBytes}` | `transfer` |
| Worker | `POST /api/internal/media/jobs/{jobId}/result-complete` | `{leaseId, skipCollision?}` | `{jobId, status}` |

작업 조회의 `attemptCount`는 지금까지 점유된 횟수입니다. `errorCode`는 재시도를 기다리는 `QUEUED`(`attemptCount > 0`) 또는 `FAILED`일 때 마지막 실패 코드를 담고, 그 밖의 상태에서는 `null`입니다. 실패 코드에는 `INPUT_DOWNLOAD_FAILED`, `LEASE_EXPIRED`, [처리 실패 보고](#처리-실패-보고)의 코드가 포함됩니다. 새 점유가 시작되면 이전 시도의 코드는 응답에 나타나지 않습니다. `retryAvailableAt`은 재시도를 기다리는 `QUEUED`일 때 다시 선택될 수 있는 ISO 8601 시각이며 그 밖에는 `null`입니다. 이미 지난 시각일 수 있습니다. 사용자 안내 문구는 브라우저에서 정합니다. 다른 응답의 `{jobId, status}` 형식은 바뀌지 않습니다.

`transfer`는 `{url, method, expiresAt, sizeBytes}`입니다. `url` 전체를 변경 없이 사용합니다. `PUT`은 multipart 폼이 아닌 **파일 바이트 자체**를 보냅니다. 만료는 ISO 8601 시각입니다. 전송 URL·토큰을 기록하거나 공유하지 않습니다. 응답에는 `Cache-Control: no-store`가 붙습니다.

원본은 MP4, MOV, WebM·최대 512 MiB, 결과는 PLY·최대 256 MiB, 충돌 파일은 GLB·최대 64 MiB입니다. 백엔드는 URL 발급 시 요청 크기를 검증하고, 완료 보고 시 저장 객체의 크기와 비교합니다. PAR 자체는 파일 크기를 강제하지 않습니다. 백엔드의 확인 범위는 객체 메타데이터이며, 영상 디코딩이나 파일 내용 검사는 포함하지 않습니다.

- 상태: `UPLOADING → QUEUED → PROCESSING → RESULT_READY`. 입력 다운로드 실패는 조건에 따라 `PROCESSING → QUEUED` 또는 `FAILED`, 처리 실패는 `PROCESSING → FAILED`로 전환합니다. `RESULT_READY`는 **파일 저장 확인**을 뜻하며, 소유자에게만 미리보기를 허용합니다. 검수 승인이나 공개를 의미하지 않습니다.
- 자동 점유는 실행 가능한 `QUEUED` 작업을 `queued_at`, 작업 ID 순으로 선택하고 한 트랜잭션에서 `PROCESSING`으로 바꿉니다. `available_at`이 미래인 작업과 다른 Worker가 잠근 행은 점유하지 않습니다. 선택 후 받은 `leaseId`로 지정 작업의 `/claim`을 호출하면 원본 읽기 URL을 받습니다. `leaseId`가 있는 `/claim` 요청은 현재 유효한 점유의 읽기 URL 갱신에만 사용하며, 작업이 재대기 중이면 이전 `leaseId`로 요청해도 `409`를 반환하고 새 시도를 만들지 않습니다. 작업 ID를 지정하고 `leaseId: null`을 보내는 기존 수동 점유는 `QUEUED` 작업에만 허용하며, 이 경로에는 대기 순서가 적용되지 않습니다. 만료된 `PROCESSING` 작업은 기존 점유 ID나 새 점유 요청으로 재점유할 수 없고 `409`를 반환합니다.
- 새 점유마다 `attempt_count`가 증가하고 최대 3번 점유할 수 있습니다. `input-failed`와 `processing-failed`는 현재 유효한 점유 ID로 결과 업로드 전에만 호출할 수 있습니다. 같은 점유 ID·오류 코드의 보고를 재요청하면 기존 결과를 반환하며 시도 횟수를 늘리지 않습니다. 다른 오류 코드나 새 점유 후의 이전 보고는 거부합니다.
- 입력 실패의 `retryable: true`는 첫 실패 후 30초, 두 번째 실패 후 60초 뒤 재점유를 허용하고 세 번째에는 `FAILED`로 전환합니다. `false`는 즉시 `FAILED`입니다. DB 오류 코드는 `INPUT_DOWNLOAD_FAILED`입니다. 처리 실패는 아래 [처리 실패 보고](#처리-실패-보고)에 따라 `retryable: false`만 받습니다.
- 대기 시각은 초 단위이므로 같은 초에 대기 상태가 된 작업은 작업 ID 순으로 처리합니다. 이 API만으로 GPU 전체의 동시 실행 수가 제한되거나 만료 작업이 자동 복구되지는 않습니다. 큐 V3 이전 대기 작업의 `queued_at = 0`은 실제 접수 시각이 아니라 시각 미상 표시값입니다.
- URL은 읽기 5분, 쓰기 최대 15분입니다. Worker 점유는 6시간이며 활성 점유 ID를 보관해야 합니다. 점유 만료만으로는 이전 GPU 계산이 중단됐다고 보지 않으므로 작업은 `PROCESSING`에 남습니다. 이전 실행이 중단됐음을 운영자가 확인했을 때만 별도 복구 토큰으로 `recover-expired`를 호출합니다. `previousExecutionStopped: true`는 필수 선언이며 백엔드가 GPU 실행을 직접 검증하지는 않습니다. 기존 점유 ID가 일치하고 이미 만료됐을 때에만 복구할 수 있습니다. `retryable: true`는 남은 시도가 있으면 기존 30초·60초 지연 후 `QUEUED`, 한도에 도달하면 `FAILED`로 전환하며 `false`는 즉시 `FAILED`입니다. 복구 시 이전 결과 쓰기 권한을 회수하고 결과 키를 지웁니다. 같은 점유 ID의 복구 요청은 중복 적용하지 않고, 새 점유가 시작된 뒤에는 이전 요청을 거부합니다. 결과 URL을 재발급하면 새 저장 키를 사용합니다.
- `heartbeat`는 현재 `PROCESSING` 작업의 유효한 점유 ID에만 허용하고, 점유 만료 시각을 최소 호출 시점 6시간 뒤까지 연장합니다. 이미 만료됐거나 완료·실패한 작업의 점유는 되살리지 않습니다. 점유 횟수는 늘어나지 않습니다. Worker의 단발 명령은 한 번만 갱신하고, `run-process`와 `process-next`는 로컬 처리 명령 실행 중 60초마다 호출합니다.
- 상태 코드는 요청 형식 오류 `400`, 인증 실패 `401`, 없거나 소유자가 아닌 작업 `404`, 미완료·권한 없는 점유·크기 불일치 등 상태 충돌 `409`, 스토리지 오류 `502`입니다. 완료 요청은 동일 작업/점유에서 다시 호출할 수 있습니다. 잘못된 원본을 다시 올리려면 새 작업을 생성합니다.

### 충돌 파일

[결정 0011](../docs/decisions/0011-listing-details-photos-collision.md)에 따라 결과에는 선택적으로 충돌 데이터 GLB를 붙일 수 있습니다. 충돌 파일이 없어도 작업은 지금처럼 `RESULT_READY`가 됩니다.

- `collision-upload`는 같은 점유로 `result-upload`를 먼저 받은 뒤에만 호출하며, 그 전이면 `409`입니다. 키는 현재 결과 키와 같은 접두사의 `outputs/<작업 ID>/<결과 ID>/room.collision.glb`입니다. 다시 호출하면 이전 쓰기 권한을 회수하고 같은 키로 새 권한을 줍니다. `result-upload`를 다시 받으면 결과 키가 바뀌므로 저장된 충돌 키를 지우고 충돌 쓰기 권한도 회수합니다.
- `result-complete`는 충돌 키가 기록돼 있으면 충돌 쓰기 권한도 회수하고 저장된 GLB의 크기를 선언값과 비교합니다. 다르거나 객체가 없으면 `409`이며 상태를 바꾸지 않습니다. GLB 업로드에 실패해 PLY만으로 완료하려면 `skipCollision: true`를 보냅니다. 이때 충돌 키를 지우고 권한을 회수한 뒤 PLY만 확인합니다.
- GLB는 PLY와 같은 좌표계·단위의 삼각형 메시입니다. 백엔드는 크기만 확인하고 내용·좌표계는 검사하지 않습니다.
- 미리보기 응답은 기존 형식을 유지하고 필드 하나를 더한 `{url, method, expiresAt, sizeBytes, collision}`입니다. 기존 소비자는 그대로 동작합니다. 방문자 투어 응답은 `{tourId, transfer, collision}`입니다. `collision`은 충돌 파일이 있으면 PLY와 같은 만료 시각의 읽기 `transfer`, 없으면 `null`입니다.
- 읽기 권한은 PLY와 GLB 두 개를 발급합니다. 둘째 발급이 실패하거나 방문자 투어의 발급 후 재확인에서 공개 상태가 바뀌었으면 발급한 권한을 모두 회수합니다.
- 수동 복구로 결과 키를 지울 때 충돌 키와 쓰기 권한도 함께 지웁니다.

### 메타데이터 파일

- `metadata-upload`는 유효한 Worker 점유와 기존 PLY 결과 키가 있어야 합니다. PLY 업로드 권한 발급 전에는 `409`입니다.
- 키는 PLY와 같은 결과 접두사의 `outputs/<작업 ID>/<결과 ID>/room.meta.json`입니다. 재발급하면 이전 메타 쓰기 권한을 회수하고 같은 키로 새 권한을 발급합니다.
- 선언 크기는 1~65,536 byte입니다. 현재 간소화한 카메라 설정 JSON을 대상으로 정한 초기 상한이며 공식 권장 수치는 아닙니다. 쓰기 URL은 기존 정책과 같이 최대 15분이며 점유 만료 시각을 넘지 않습니다.
- Worker는 PLY → 충돌 GLB → 메타데이터 순서로 업로드한 뒤 완료를 보고합니다. `result-complete`는 메타데이터 키가 있으면 쓰기 권한을 회수하고 실제 객체 크기를 확인합니다. 객체 누락·크기 불일치는 `409`이며 완료 처리하지 않습니다. 백엔드는 JSON 내용을 읽거나 스키마를 검증하지 않습니다.
- PLY 재업로드·재점유·만료 복구 시 이전 메타데이터 키·크기·쓰기 권한 정보를 초기화합니다. PLY 재업로드는 새 결과 접두사를 만들므로 GLB와 메타데이터도 함께 올려야 합니다. 이 처리는 이전 객체 자체의 삭제를 의미하지 않습니다.
- 소유자 미리보기 응답의 `metadata`와 방문자 투어 응답의 `metadata`는 `{url, method, expiresAt, sizeBytes}` 형식의 읽기 정보입니다. PLY·GLB와 같은 만료 시각의 5분 URL을 발급합니다. 메타데이터가 없는 기존 결과는 `metadata: null`이며 완료·조회가 가능합니다.
- 읽기 URL 발급이 중간에 실패하면 이미 발급한 권한을 모두 회수 시도합니다. 공개 상태 재확인에서 공개 해제·숨김을 발견한 경우에도 메타데이터를 포함한 발급 권한을 회수합니다. 기존 인증·소유권·공개 범위와 `no-store` 정책은 유지합니다.

Worker가 생성하는 JSON 구조는 다음과 같습니다. 좌표값은 장면마다 계산하며 예시 숫자를 고정 적용하지 않습니다.

| 필드 | 형식·의미 |
| --- | --- |
| `schemaVersion` | 정수 `1` |
| `up` | PLY 좌표계에서 위를 향하는 유한한 단위 벡터 `[x, y, z]`. 현재 Worker는 Nerfstudio `up` 정렬 기준 `[0, 0, 1]` 사용 |
| `startCamera.position` | PLY 좌표계의 유한한 위치 `[x, y, z]` |
| `startCamera.forward` | 정면 방향의 유한한 단위 벡터. `up`과 평행하지 않으며 위아래 기울기가 포함될 수 있음 |
| `startCamera.sourceImage` | 시작 카메라를 선택한 입력 이미지의 파일 이름. 절대 경로를 포함하지 않음 |
| `floor` | 추정할 수 없으면 `null`, 성공하면 아래 네 필드를 가진 객체 |
| `floor.normal` | 위쪽을 향하는 유한한 단위 법선 벡터 `[x, y, z]` |
| `floor.height` | 평면 방정식 `normal · position = height`의 상수. 단순 Z 좌표나 미터 단위 높이가 아님 |
| `floor.inlierRatio` | 필터링·표본 추출한 바닥 후보 중 최종 인라이어 비율. 전체 가우시안 비율이나 신뢰 확률이 아님 |
| `floor.method` | 현재 `"ransac_svd"` |

PLY·충돌 GLB·카메라·바닥은 동일한 좌표계·스케일을 사용합니다. 바닥 추정은 PLY 자체를 회전·수정하지 않습니다. 뷰어는 유효한 `floor.normal`(유한한 3차원 벡터이며 `up`과 30° 이내, Worker의 허용 기울기와 같음)을 우선 사용하고 없으면 `up`으로 대체하며, PLY·GLB·카메라에 같은 회전을 적용합니다. 시작 시선은 `startCamera.forward`를 그 바닥 평면에 내린 방향입니다. 뷰어는 64 KiB를 넘거나 형식이 다른 메타데이터를 무시하고 기본 방향으로 엽니다. 실측 스케일·충돌 없는 시작점·닫힌 바닥과 천장을 보장하지 않습니다. 생성 규칙·초기 추정값·한계는 [Worker 안내](../gpu-worker/README.md#장면-메타데이터와-바닥-추정)에 있습니다.

### 처리 실패 보고

`processing-failed`의 `retryable`은 필수이며 `false`만 허용합니다. `true`·누락은 `400`이고 작업 상태를 변경하지 않습니다. 연산 실패의 원인을 확인하지 않은 자동 재시도는 하지 않습니다. 입력 다운로드의 일시 오류 재시도와 운영자의 만료 복구 정책은 유지합니다.

- 상세 필드가 모두 없으면 기존 일반 오류 코드 `PROCESSING_FAILED`로 저장합니다.
- 일반 단계 실패는 허용된 `code`를 보내고 등록 장수·매칭 필드는 생략합니다.
- `INSUFFICIENT_REGISTERED_IMAGES`는 `matching: "sequential" | "exhaustive"`, 정수 `registeredImages`, 정수 `totalImages`를 함께 보냅니다. `totalImages > 0`, `0 ≤ registeredImages ≤ totalImages`를 만족해야 합니다.
- 알 수 없는 코드, 기준 미달 정보의 누락·범위 오류, 다른 코드에 등록 정보를 섞은 요청은 `400`입니다.
- 수용한 실패는 `FAILED`, `last_error_code`에 코드 저장, 재시도 시각 제거로 처리합니다. 등록 장수와 매칭 방식은 요청 검증에만 사용하며 DB에 저장하거나 조회 응답으로 제공하지 않습니다. 사용자 승인 재처리 API도 아직 구현하지 않았습니다.

| 구분 | 허용 오류 코드 |
| --- | --- |
| 일반 처리 | `PROCESSING_FAILED` |
| 전처리 | `PREPROCESS_FAILED`, `INPUT_VIDEO_NOT_FOUND`, `INVALID_PREPROCESS_SETTINGS`, `FRAME_OUTPUT_EXISTS`, `FFMPEG_NOT_FOUND`, `FRAME_EXTRACTION_FAILED`, `FRAME_EXTRACTION_TIMEOUT`, `NO_EXTRACTED_FRAMES` |
| COLMAP | `COLMAP_FAILED`, `INVALID_COLMAP_SETTINGS`, `COLMAP_NOT_FOUND`, `COLMAP_COMMAND_FAILED`, `COLMAP_COMMAND_TIMEOUT`, `COLMAP_FEATURE_EXTRACTION_FAILED`, `COLMAP_FEATURE_EXTRACTION_TIMEOUT`, `COLMAP_MATCHING_FAILED`, `COLMAP_MATCHING_TIMEOUT`, `COLMAP_MAPPING_FAILED`, `COLMAP_MAPPING_TIMEOUT`, `INSUFFICIENT_REGISTERED_IMAGES` |
| 학습 입력·환경 | `INVALID_TRAINING_SETTINGS`, `INVALID_NERFSTUDIO_SETTINGS`, `TRAINING_IMAGES_NOT_FOUND`, `COLMAP_MODEL_FILES_MISSING`, `TRAINING_OUTPUT_EXISTS`, `NERFSTUDIO_NOT_FOUND`, `NERFSTUDIO_FAILED`, `NERFSTUDIO_TIMEOUT` |
| 학습·내보내기 | `TRAINING_FAILED`, `TRAINING_TIMEOUT`, `TRAINING_CONFIG_NOT_FOUND`, `TRAINING_CHECKPOINT_NOT_FOUND`, `EXPORT_FAILED`, `EXPORT_TIMEOUT` |
| PLY 검증 | `PLY_NOT_FOUND`, `INVALID_PLY_HEADER`, `INVALID_GAUSSIAN_DATA`, `PLY_SIZE_MISMATCH` |
| 충돌 설정·실행 환경 | `INVALID_COLLISION_SETTINGS`, `SPLAT_TRANSFORM_NOT_FOUND`, `NODE_NOT_FOUND` |
| 충돌 입력·출력 경로 | `COLLISION_PLY_NOT_FOUND`, `INVALID_COLLISION_PLY`, `COLLISION_OUTPUT_EXISTS` |
| 충돌 메시 생성 | `COLLISION_MESH_FAILED`, `COLLISION_MESH_TIMEOUT`, `COLLISION_MESH_COMMAND_FAILED` |
| 충돌 GLB 검증 | `COLLISION_GLB_NOT_FOUND`, `INVALID_COLLISION_GLB` |
| 장면 메타데이터 생성 | `SCENE_METADATA_FAILED` |
새 코드 추가 시 Worker 생성 코드·백엔드 허용 목록·이 계약·테스트를 함께 확인합니다. 브라우저에 표시할 안내 문구와 후속 조치는 코드와 구분합니다.

## 매물과 투어 공개

[결정 0009](../docs/decisions/0009-listing-tour-versions.md)에 따른 API입니다.

매물 API는 등록자·관리자·방문자 경로 모두 Google 로그인을 켠 환경(`BANGPICK_AUTH_ENABLED=true`)에서만 제공하며, 로그인을 끈 환경에서는 열리지 않습니다(세션 없는 조회 `401`, 상태 변경 `403`). 회원 세션으로 인증하고 매물 소유자를 확인하며, 상태를 바꾸는 요청에는 기존처럼 CSRF 토큰이 필요합니다. 로그인을 끈 개발 토큰 모드의 작업 소유자는 회원이 아니므로 매물을 가질 수 없습니다. 방문자 API(`/api/public/**`)는 로그인 없이 호출하며 공개 매물만 다룹니다. 관리자 API는 `/api/admin/**`의 기존 역할 확인을 따릅니다. 기존 Worker API와 처리 명령 인터페이스는 호환되며, 충돌 파일 업로드(`collision-upload`, `skipCollision`)와 메타데이터 업로드(`metadata-upload`)를 선택적으로 제공합니다.

| 호출자 | HTTP·경로 | 요청 JSON | 성공 응답 |
| --- | --- | --- | --- |
| 등록자 | `POST /api/listings` | `{title}` | `ownerListing` (`DRAFT`) |
| 등록자 | `GET /api/listings/mine` | 본문 없음 | `[ownerListing]` |
| 등록자 | `GET /api/listings/{listingId}` | 본문 없음 | `ownerListing` |
| 등록자 | `PATCH /api/listings/{listingId}` | `ownerListing`의 수정 가능 필드 일부 | `ownerListing` |
| 등록자 | `DELETE /api/listings/{listingId}` | 본문 없음 | `204` |
| 등록자 | `GET /api/listings/{listingId}/photos` | 본문 없음 | `[ownerPhoto]` |
| 등록자 | `POST /api/listings/{listingId}/photos` | `{contentType, sizeBytes}` | `{photoId, transfer}` |
| 등록자 | `POST /api/listings/{listingId}/photos/{photoId}/complete` | 본문 없음 | `ownerPhoto` |
| 등록자 | `PUT /api/listings/{listingId}/photos/order` | `{photoIds}` | `204` |
| 등록자 | `DELETE /api/listings/{listingId}/photos/{photoId}` | 본문 없음 | `204` |
| 등록자 | `POST /api/media/jobs` | `{contentType, sizeBytes, listingId?}` | `{jobId, transfer}` (기존과 같음) |
| 등록자 | `GET /api/listings/{listingId}/jobs` | 본문 없음 | `[{jobId, status, errorCode, attemptCount, createdAt}]` |
| 등록자 | `GET /api/listings/{listingId}/tours` | 본문 없음 | `[tour]` |
| 등록자 | `POST /api/listings/{listingId}/tours/{tourId}/approve` | 본문 없음 | `tour` |
| 등록자 | `POST /api/listings/{listingId}/tours/{tourId}/reject` | 본문 없음 | `tour` |
| 등록자 | `POST /api/listings/{listingId}/publish` | `{tourId}` | `ownerListing` (`PUBLISHED`) |
| 등록자 | `POST /api/listings/{listingId}/unpublish` | 본문 없음 | `ownerListing` (`DRAFT`) |
| 관리자 | `GET /api/admin/listings?status=PUBLISHED\|HIDDEN` | 본문 없음 | `{items: [adminListing], hasMore}` |
| 관리자 | `POST /api/admin/listings/{listingId}/hide` | `{reason}` | `adminListing` (`HIDDEN`) |
| 관리자 | `POST /api/admin/listings/{listingId}/unhide` | 본문 없음 | `adminListing` (`DRAFT`) |
| 방문자 | `GET /api/public/listings?bbox=minLng,minLat,maxLng,maxLat` | 본문 없음 | `[publicListing]` (최대 200개) |
| 방문자 | `GET /api/public/listings/{listingId}` | 본문 없음 | `publicListingDetail` |
| 방문자 | `POST /api/public/listings/{listingId}/tour` | 본문 없음 | `{tourId, transfer, collision, metadata}` |

### 응답 형식

- `ownerListing`은 `{listingId, status, title, description, address, addressDetail, buildingName, regionName, latitude, longitude, propertyType, transactionType, roomStructure, salePriceWon, depositWon, monthlyRentWon, maintenanceFeeWon, maintenanceIncluded, areaM2, supplyAreaM2, floor, totalFloors, roomCount, bathroomCount, direction, directionBasis, approvalDate, parkingAvailable, heatingType, moveInType, moveInDate, minContractMonths, petsAllowed, moveInRegistration, jeonseLoanAvailable, options, publishedTourId, hiddenReason, hiddenAt, createdAt, updatedAt}`입니다. `listingId`, `status`, `publishedTourId`, `hiddenReason`, 시각 필드는 수정할 수 없습니다. `hiddenReason`·`hiddenAt`은 관리자가 숨긴 이유와 시각이며 `HIDDEN`이 아니면 `null`입니다. 숨긴 관리자의 ID는 등록자에게 보내지 않습니다. 상세 주소(`address`·`addressDetail`), 건물명, 정확한 좌표는 소유자 본인의 응답에만 담깁니다. 관리자 응답에도 넣지 않습니다.
- 값의 규칙([결정 0011](../docs/decisions/0011-listing-details-photos-collision.md)): `null`은 미확인·미입력이고, 숫자 0과 `false`는 실제 값입니다. 금액은 원 단위 0 이상 정수, 면적은 0 초과 99999.99 이하 ㎡(소수 둘째 자리), 해당 층(`floor`)은 -10~200의 정수(지하는 음수, 0도 허용), 전체 층수(`totalFloors`)는 1~200이며 둘 다 있으면 `floor ≤ totalFloors`여야 합니다(아니면 `400`). 방·욕실 개수는 0~50, 최소 계약 기간은 1~120개월, 날짜는 `YYYY-MM-DD`입니다. `addressDetail`은 100자, `buildingName`은 100자까지입니다.
- 코드 값: `propertyType` `APARTMENT`·`VILLA`·`HOUSE`·`OFFICETEL`, `transactionType` `SALE`·`JEONSE`·`MONTHLY`·`SHORT_TERM`, `roomStructure` `OPEN_ONE_ROOM`·`SEPARATED_ONE_ROOM`·`DUPLEX`·`TWO_ROOM`·`THREE_PLUS_ROOM`, `direction` `N`·`NE`·`E`·`SE`·`S`·`SW`·`W`·`NW`, `directionBasis` `MAIN_ROOM`·`LIVING_ROOM`·`ENTRANCE`, `heatingType` `INDIVIDUAL`·`CENTRAL`·`DISTRICT`, `moveInType` `IMMEDIATE`·`NEGOTIABLE`·`DATE`. 알 수 없는 코드는 `400`입니다. 입주 시기가 `DATE`이면 `moveInDate`가 있어야 하고(없으면 `400`), 다른 값으로 바꾸거나 지우면 `moveInDate`를 함께 지웁니다.
- `options`와 `maintenanceIncluded`는 코드 배열이며 `PATCH`에서 배열 전체로 바꿉니다. 중복 코드는 `400`이고 응답은 코드 이름순입니다. 빈 배열은 "없음"이 아니라 "선택한 항목 없음"이고, `null`을 보내면 빈 배열과 같습니다. 옵션 코드는 `REFRIGERATOR`·`WASHER`·`AIR_CONDITIONER`·`BED`·`WARDROBE`·`DESK`·`TV`·`INDUCTION`·`GAS_RANGE`·`MICROWAVE`·`ELEVATOR`·`CCTV`·`DOOR_SECURITY`·`INTERPHONE`·`INTERNET`·`VERANDA`·`PARKING_LOT`, 관리비 포함 항목은 `WATER`·`ELECTRICITY`·`GAS`·`INTERNET`·`TV`·`CLEANING`·`HEATING`입니다.
- 기존 매물의 이전(V8): `roomType`의 `ONE_ROOM`은 `roomCount = 1`, `TWO_ROOM`은 `roomStructure = TWO_ROOM`·`roomCount = 2`, `OFFICETEL`은 `propertyType = OFFICETEL`로 옮기고 `OTHER`는 옮기지 않습니다. 거래 유형은 월세가 0이면 `JEONSE`(이때 월세는 `null`로 지움), 0보다 크면 `MONTHLY`, 없으면 `null`입니다. 이전 후 새 공개 조건을 만족하지 못하는 공개 매물(예: 보증금·월세 0원)은 비공개(`DRAFT`)로 내리고 공개 버전 지정을 지웁니다. `roomType` 필드는 요청·응답에서 뺐습니다.
- `adminListing`은 `{listingId, status, ownerId, title, regionName, propertyType, transactionType, salePriceWon, depositWon, monthlyRentWon, areaM2, hiddenReason, hiddenBy, hiddenAt, createdAt, updatedAt}`입니다. 가격은 `publicListing`처럼 거래 유형에 맞는 것만 담습니다. `ownerId`·`hiddenBy`는 내부 회원 ID입니다(회원 이름·이메일은 저장하지 않음). 상세 주소, 건물명, 정확한 좌표는 넣지 않습니다.
- 관리자 목록은 `status`로 `PUBLISHED` 또는 `HIDDEN`만 고를 수 있고, 생략하면 둘 다입니다. 작성 중(`DRAFT`)·삭제(`DELETED`) 매물과 그 밖의 값은 고를 수 없습니다(`400`). `updatedAt`·`listingId` 내림차순으로 최대 200개를 `items`에 담고, 그보다 많으면 `hasMore`가 `true`입니다. 더 오래된 매물을 넘겨 보는 방법은 아직 없습니다(매물이 200개를 넘으면 커서를 추가합니다).
- 숨김 사유(`reason`)는 앞뒤 공백을 뺀 1~500자 문자열이며, 없거나 비었거나 문자열이 아니거나 줄바꿈·탭 외의 제어 문자·서식 문자(글자 방향을 바꾸는 BiDi 문자 등)가 있으면 `400`입니다. Windows 줄바꿈(`\r\n`)은 `\n`으로 바꿔 저장합니다. 사유는 등록자에게 그대로 보이므로 신고자 정보나 내부 메모를 적지 않습니다. 숨길 때 사유·관리자·시각을 기록합니다. 이미 숨긴 매물에 같은 사유로 다시 요청하면(응답 유실 뒤 재시도) 현재 값을 돌려주고, 다른 사유면 기존 기록을 덮지 않고 `409`입니다. V11 이전에 숨겨 기록이 없는(`null`) 매물은 숨김 요청으로 기록을 채웁니다. 해제하면 세 값을 지웁니다.
- 관리자는 숨긴 매물의 사진·3D 투어·설명을 다시 볼 수 없습니다. 해제해도 공개되지 않고 비공개(`DRAFT`)가 되어, 등록자가 고친 뒤 다시 공개해야 방문자에게 보이고 그때 관리자가 공개 화면으로 다시 확인할 수 있기 때문입니다. 관리자가 여러 명이 되거나 등록자 이의 제기를 받게 되면 관리자 단건 조회와 숨김 이력 보관을 검토합니다.
- `ownerPhoto`는 `{photoId, status, contentType, sizeBytes, position, createdAt, transfer}`입니다. `status`는 `UPLOADING`·`READY`, `position`은 `READY` 사진의 0부터의 순서이며 0이 대표 사진이고 `UPLOADING`이면 `null`입니다. `transfer`는 `READY`일 때 5분 읽기 URL, 그 밖에는 `null`입니다. 사진 목록은 `READY`를 `position` 순으로, 이어서 `UPLOADING`을 `createdAt` 순으로 담습니다.
- `tour`는 `{tourId, jobId, reviewStatus, createdAt, reviewedAt, approvedAt, published}`입니다. 등록자는 결과를 기존 `POST /api/media/jobs/{jobId}/preview`로 미리 봅니다.
- `publicListing`은 `{listingId, title, regionName, approxLatitude, approxLongitude, propertyType, transactionType, roomStructure, roomCount, salePriceWon, depositWon, monthlyRentWon, areaM2}`입니다. 가격은 거래 유형에 맞는 것만 담고 나머지는 `null`입니다(매매는 매매가, 전세는 보증금, 월세·단기임대는 보증금과 월세). 저장된 다른 가격은 등록자 응답에만 남습니다.
- `publicListingDetail`은 `publicListing`에 `description`, `maintenanceFeeWon`, `maintenanceIncluded`, `supplyAreaM2`, `floor`, `totalFloors`, `bathroomCount`, `direction`, `directionBasis`, `approvalYear`, `parkingAvailable`, `heatingType`, `moveInType`, `moveInDate`, `minContractMonths`, `petsAllowed`, `moveInRegistration`, `jeonseLoanAvailable`, `options`, `photos: [{photoId, transfer}]`를 더합니다. 사용승인일은 날짜 대신 연도(`approvalYear`)만 공개합니다. 지역명과 정확한 사용승인일·전체 층수를 함께 공개하면 건축물대장과 대조해 건물을 특정할 수 있기 때문입니다. 상세 주소, 건물명, 정확한 좌표, 소유자 ID, 작업 ID, 저장 키는 넣지 않습니다.
- 시각은 ISO 8601입니다. 목록은 따로 적지 않으면 `createdAt` 내림차순입니다. 방문자 목록은 `listingId` 순으로 최대 200개를 반환합니다.
- 방문자 `tour`의 `transfer`는 기존 형식이며 5분 읽기 URL입니다. `collision`은 [충돌 파일](#충돌-파일), `metadata`는 [메타데이터 파일](#메타데이터-파일) 규칙을 따릅니다. 이 경로는 회원과 무관한 읽기 권한만 발급하므로 CSRF 검사에서 제외합니다.
- 이 절의 모든 응답에는 `Cache-Control: no-store`가 붙습니다. 숨김·공개 해제 뒤 공유 캐시에 매물 정보가 남지 않게 하기 위함입니다.

### 위치 공개

근사 좌표는 정확한 좌표의 위도·경도를 각각 0.01° 격자 칸의 중심(`floor(값 / 0.01) × 0.01 + 0.005`)으로 바꾼 값이며, 좌표를 저장하거나 바꿀 때 함께 저장합니다. 방문자 목록의 `bbox` 포함 여부, 정렬, 200개 선택은 모두 저장된 근사 좌표로만 판단합니다. 정확한 좌표로 필터링하면 `bbox`를 좁혀 가며 실제 위치를 역추적할 수 있기 때문입니다. 같은 칸 안의 매물은 정확한 좌표와 관계없이 어떤 `bbox`에서도 같은 결과를 내야 합니다.

### 매물 사진

- 등록자는 매물마다 최대 10장(`UPLOADING` 포함)을 올립니다. 형식은 `image/jpeg`·`image/webp`, 장당 최대 5 MiB입니다. 브라우저는 크기와 관계없이 **모든 사진을 다시 인코딩**해 긴 변 1600px 이하로 줄이고 EXIF(촬영 위치 GPS 포함)를 지운 뒤 올립니다. 백엔드는 파일 내용을 검사하지 않으므로 API로 직접 올린 파일의 메타데이터는 막지 못합니다.
- `POST .../photos`는 `UPLOADING` 행을 만들고 키 `photos/<매물 ID>/<사진 ID>.<jpg|webp>`의 15분 쓰기 URL을 줍니다. 10장을 넘으면 `409`입니다. `HIDDEN`이면 `409`입니다.
- `complete`는 쓰기 권한을 회수하고 저장 객체 크기를 선언값과 비교해 `READY`로 바꾸며 순서의 맨 뒤에 둡니다. 크기가 다르거나 객체가 없으면(쓰기 URL이 만료돼 올리지 못한 경우 포함) `409`이고 행은 `UPLOADING`으로 남습니다. 이 행은 등록자가 지울 때까지 장수에 포함됩니다. 이미 `READY`면 현재 값을 반환합니다. 업로드 도중 매물이 숨겨져도 `complete`는 허용해 장수가 묶이지 않게 합니다.
- `order`의 `photoIds`는 `READY` 사진 전체를 중복 없이 한 번씩 담아야 하며, 다르면 `400`입니다. 읽기 URL을 다시 만들지 않도록 `204`로 응답합니다.
- 사진 `DELETE`는 `UPLOADING`이면 쓰기 권한부터 회수하고, 객체를 지운 뒤(이미 없으면 성공으로 봄) 행을 지우고 뒤의 순서를 당깁니다. 객체 삭제가 실패하면 `502`이며 행은 남아 다시 지울 수 있습니다.
- 목록 조회(`GET .../photos`)는 `HIDDEN`에서도 허용합니다.
- 상태 확인은 매물 행을 잠근 짧은 트랜잭션에서 하고, 스토리지 호출은 잠금 밖에서 합니다.
- 방문자 상세는 공개 매물의 `READY` 사진마다 5분 읽기 URL을 만든 뒤 공개 상태를 다시 확인합니다. 그사이 공개 해제·숨김이 커밋됐으면 발급한 URL을 모두 회수하고 `404`입니다. URL 발급이 중간에 실패하면 발급한 URL을 회수하고 사진 없이(`photos: []`) 응답합니다. 스토리지가 설정되지 않은 환경도 사진 없이 응답합니다.
- 스토리지가 설정되지 않은 환경에서 등록자 사진 API는 `503`입니다.

### 매물 삭제

- 등록자 `DELETE`는 `DRAFT`만 받습니다(`PUBLISHED`·`HIDDEN`은 `409`). 매물 행을 잠근 짧은 트랜잭션에서 `DELETED`로 바꿔 동시 요청(사진 업로드·공개·숨김)을 막은 뒤, 잠금 밖에서 사진의 쓰기 권한 회수와 객체 삭제를 시도합니다. 정리에 실패한 사진 행과 객체는 남고 응답은 `204`입니다. 남은 자료의 정리는 보관 정책과 함께 정합니다.
- `DELETED` 매물은 등록자·관리자·방문자 매물 API에서 `404`이고, 내 매물 목록(`mine`)에서 빠지며, `listingId`로 새 작업을 만들 수 없습니다(`404`). 다시 `DELETE`해도 `404`입니다. 이미 만든 작업은 소유자가 작업 ID로 계속 조회·미리보기할 수 있습니다.
- 스토리지가 설정되지 않은 환경에서도 삭제는 허용합니다. 이때 사진 객체 정리는 하지 않습니다.

### 상태와 전환

| 매물 상태 | 등록자 `PATCH` | `publish` | `unpublish` | 관리자 `hide` | 관리자 `unhide` |
| --- | --- | --- | --- | --- | --- |
| `DRAFT` | 허용 | 조건 충족 시 `PUBLISHED` | 현재 값 반환 | `HIDDEN` | `409` |
| `PUBLISHED` | 허용, 공개 필수 필드 삭제는 `409` | 공개 버전 교체 | `DRAFT` | `HIDDEN` | `409` |
| `HIDDEN` | `409` | `409` | `409` | 같은 사유는 현재 값, 기록이 없으면 채움, 다른 사유는 `409` | `DRAFT` |

`DELETED`는 등록자 `DELETE`로만 들어가며 이후 모든 요청이 `404`입니다([매물 삭제](#매물-삭제)). 사진 업로드·순서 변경·삭제는 `DRAFT`·`PUBLISHED`에서만 허용하고 `HIDDEN`은 `409`입니다.

- **공개 조건:** 제목·상세 주소·지역명·좌표·거래 유형과 거래 유형별 가격(`SALE`은 0보다 큰 매매가, `JEONSE`는 0보다 큰 보증금, `MONTHLY`·`SHORT_TERM`은 보증금과 0보다 큰 월세)이 있고, `tourId`가 같은 매물의 `APPROVED` 버전이어야 합니다. 공개 중인 매물에 `PATCH`해서 이 조건이 깨지면 `409`입니다.
- **불변 조건:** `PUBLISHED`이면 `publishedTourId`가 같은 매물의 `APPROVED` 버전이고, `DRAFT`·`HIDDEN`·`DELETED`이면 `null`입니다. `unpublish`와 `hide`는 `publishedTourId`를 비웁니다.
- **동시 요청:** 매물·투어 상태를 바꾸는 요청은 매물 행을 먼저 잠그고 투어 행을 잠근 뒤 조건을 확인합니다. 그래서 `publish`와 `hide`, `publish`와 `reject`는 순서대로 적용되며 나중에 커밋한 쪽이 불변 조건을 깨지 않습니다. 같은 매물에 서로 다른 `publish`가 겹치면 나중에 커밋한 버전이 공개됩니다.
- **숨김 중:** 진행 중인 작업은 계속 처리되고 투어 버전도 생성됩니다. 등록자의 승인·반려·공개는 `409`이며 미리보기는 허용합니다.
- **작업 생성:** `listingId`가 있으면 등록자 본인의 `HIDDEN`·`DELETED`가 아닌 매물이어야 합니다(`HIDDEN`은 `409`, `DELETED`는 `404`). 개발 토큰 모드에서 `listingId`를 보내면 `400`입니다. 생략하면 기존 개발 경로처럼 매물 없이 만듭니다.
- **투어 버전:** 매물에 연결된 작업이 `RESULT_READY`가 되는 트랜잭션에서 `PENDING`으로 하나 만듭니다. 작업당 하나이므로 완료 보고를 다시 호출해도 중복되지 않습니다. 결과 파일은 작업의 결과 키를 그대로 쓰며, `RESULT_READY` 이후 작업의 결과 키는 바뀌지 않습니다. 재처리는 새 작업과 새 투어 버전입니다.
- **검수:** `PENDING → APPROVED | REJECTED`이고, `APPROVED`는 공개 중이 아닐 때만 `REJECTED`로 바꿀 수 있습니다. `REJECTED`는 최종 상태입니다. 다시 공개하려면 새 영상을 올려 새 작업을 만듭니다. 같은 상태로의 요청은 현재 값을 반환하고 시각을 바꾸지 않습니다. `reviewedAt`은 마지막 검수 시각, `approvedAt`은 처음 승인한 시각이며 중복 승인으로 바뀌지 않습니다. 원본 영상의 보관 기한은 두지 않습니다([결정 0012](../docs/decisions/0012-drop-source-video-retention.md)).
- **경로 확인:** 중첩 경로는 `tourId`와 `listingId`를 함께 조건으로 조회합니다. 투어가 그 매물에 속하지 않거나, 매물이 본인 소유가 아니거나, 없으면 모두 `404`입니다.
- **방문자 투어:** 매물이 `PUBLISHED`이고 공개 버전이 `APPROVED`일 때만 URL을 발급합니다. 백엔드는 URL을 만든 뒤 상태를 다시 확인하고, 그사이 공개 해제·숨김이 커밋됐으면 만든 URL을 회수하고 `404`를 반환합니다. 재확인 이후의 숨김은 발급보다 나중에 일어난 것으로 봅니다. 이미 발급한 URL은 만료까지 유효합니다.
- **상태 코드:** 요청 형식 오류 `400`, 세션 없는 조회 `401`, 관리자가 아닌 회원의 관리자 API와 CSRF 실패 `403`, 없는 매물·남의 매물·공개되지 않은 매물의 방문자 조회 `404`, 위 표의 상태 충돌 `409`, 스토리지 오류 `502`입니다. 세션이 없는 상태 변경 요청은 CSRF 검사가 먼저 실패해 `403`일 수 있습니다. 백엔드에 스토리지가 설정되지 않은 환경(`BANGPICK_MEDIA_ENABLED=false`)에서 작업 목록과 방문자 `tour`는 `503`입니다.

## 로컬 처리 명령 인터페이스

Worker의 `process-next`는 신뢰할 수 있는 로컬 명령을 작업 폴더에서 실행합니다. 환경 변수 `BANGPICK_INPUT_VIDEO`는 다운로드한 원본 영상의 절대 경로, `BANGPICK_OUTPUT_PLY`는 이번 점유 ID 전용 `room.ply`의 절대 경로입니다. 명령은 파일 쓰기를 완료하고 종료 코드 0을 반환해야 Worker가 결과 업로드를 시작합니다. Worker API 토큰은 처리 명령에 전달하지 않습니다. 명령 실패나 결과 누락은 자동 재시도 없는 처리 실패로 보고하며, 업로드 이후 오류는 자동 재대기시키지 않습니다.

명령 인자의 `{matching}`은 점유 응답의 `matching` 값으로 바뀌고, 값이 없으면 `exhaustive`입니다. 명시된 `sequential`은 유지합니다. 현재 백엔드 `claim-next` 응답에는 이 필드가 없습니다.

명령이 0이 아닌 코드로 끝나면서 출력 PLY와 같은 폴더에 `failure.json`을 남기면 Worker는 형식을 검사해 `processing-failed`에 담아 보고합니다. 기본 필드는 `{code}`이고 등록 기준 미달일 때만 `{matching, registeredImages, totalImages}`를 추가합니다. 유효한 파일이 없으면 상세 코드 없는 일반 처리 실패로 보고합니다. 허용 코드 검증은 백엔드가 수행하며 보고 거부·응답 불확실 시 Worker는 다음 작업으로 넘어가지 않습니다.

Linux에서는 처리 명령을 별도 세션으로 실행하고 같은 프로세스 그룹을 종료 대상으로 삼습니다. 정상·실패 종료 뒤에도 정리 함수를 호출합니다. 세션 이탈·Worker 강제 종료·실제 Linux GPU 서버에서의 종료 보장은 미검증 범위이며, 점유 만료만으로 실행 종료를 판단하지 않습니다. 실행 예·운영체제별 제약·제한 시간은 [Worker 안내](../gpu-worker/README.md)에 있습니다.
