# GPU Worker

Worker는 원본 영상과 결과 PLY를 전송하고, 로컬 처리 명령을 실행하는 동안 점유를 갱신하는 CLI입니다. 대기 중인 작업을 반복해서 처리하거나 한 건만 골라 처리할 수 있고, 작업 ID를 직접 지정할 수도 있습니다. 전송 및 감시 기능 자체에는 GPU가 필요하지 않습니다. 영상에서 3DGS PLY를 만드는 처리 명령은 [`build-3d-scene`](#3d-장면-생성-명령)입니다.

Python 3.11 이상에서 `pyproject.toml`이 있는 디렉토리에서 환경을 준비합니다.

```sh
python -m venv .venv
.venv/bin/python -m pip install -e .
```

Windows에서는 `.venv\Scripts\python.exe -m pip install -e .`를 실행하고, 아래의 `.venv/bin/bangpick-worker` 대신 `.venv\Scripts\python.exe -m bangpick_worker`를 사용합니다.

Worker 실행 환경에 `BANGPICK_API_URL`과 `BANGPICK_MEDIA_WORKER_TOKEN`을 지정합니다. API 주소는 `/api`로 끝나야 하고, 같은 컴퓨터 또는 터널의 루프백 주소만 HTTP를 허용합니다. 예를 들어 맥에서 백엔드를 켜고 윈도우에서 보호된 터널을 통해 맥의 8080으로 연결하면 Worker 주소는 터널의 로컬 포트가 됩니다. 원격 API 주소를 직접 사용하려면 HTTPS가 필요합니다.

Worker는 백엔드 요청에 `User-Agent: bangpick-worker`를 사용합니다. 공개 배포에서 Python `urllib`의 기본 User-Agent로 보낸 요청이 백엔드에 도달하기 전에 `403`으로 차단되는 것을 확인했습니다. 별도 연결 확인 스크립트가 Python `urllib`로 백엔드를 직접 호출한다면 같은 헤더를 설정합니다.

[영상 업로드 API](../contracts/README.md#영상ply-전송)가 반환한 작업 UUID를 직접 지정하거나, `download-next`로 실행 가능한 대기 작업을 하나 가져옵니다. 결과 업로드에는 선택된 작업 UUID와 같은 작업 폴더를 사용합니다.

```sh
.venv/bin/bangpick-worker download-next --work-dir ../outputs/worker
.venv/bin/bangpick-worker process-next --work-dir ../outputs/worker -- python /path/to/processor.py
.venv/bin/bangpick-worker work-loop --work-dir ../outputs/worker -- python /path/to/processor.py
.venv/bin/bangpick-worker download <job-id> --work-dir ../outputs/worker
.venv/bin/bangpick-worker download <job-id> --work-dir ../outputs/worker --new-lease
.venv/bin/bangpick-worker heartbeat <job-id> --work-dir ../outputs/worker
.venv/bin/bangpick-worker run-process <job-id> --work-dir ../outputs/worker -- python /path/to/processor.py
.venv/bin/bangpick-worker processing-failed <job-id> --work-dir ../outputs/worker
.venv/bin/bangpick-worker upload <job-id> ./room.ply --work-dir ../outputs/worker
```

`download-next`는 백엔드의 `claim-next`를 한 번 호출합니다. 대기 작업이 없으면 `No queued job`을 출력하고 정상 종료합니다. 작업이 있으면 `<job-id>/lease`에 점유 ID를 먼저 저장하고 `<job-id>/source.*`에 영상을 다운로드합니다. 현재 명령은 한 번 실행하고 종료하며 학습을 시작하지 않습니다.

`process-next`는 잠금을 잡은 뒤 작업 1건을 점유하고 다운로드·처리 명령·PLY 확인·업로드·완료 보고까지 수행한 후 종료합니다. 대기 작업이 없으면 처리 명령을 실행하지 않습니다. 처리 명령의 현재 디렉터리는 `<work-dir>/<job-id>`이며, 입력 영상 절대 경로는 `BANGPICK_INPUT_VIDEO`, 결과 PLY 절대 경로는 `BANGPICK_OUTPUT_PLY` 환경 변수로 전달합니다. 결과는 점유 ID별 `<job-id>/attempts/<lease-id>/room.ply`에 만들어 이전 시도의 파일과 분리합니다. 처리 명령은 하위 프로세스와 파일 쓰기를 마친 뒤 종료해야 합니다.

처리 명령 인자의 `{matching}`은 점유 응답의 COLMAP 매칭 방식으로 바뀝니다. 응답에 값이 없으면 `exhaustive`를 사용하고, 명시적으로 전달된 `sequential`은 유지합니다. 현재 백엔드 `claim-next` 응답에는 이 필드가 없습니다.

`work-loop`는 같은 처리 과정을 반복합니다. 작업이 없으면 5초 기다렸다가 다시 조회하고, 완료되거나 백엔드가 실패를 `QUEUED` 또는 `FAILED`로 확인하면 바로 다음 작업을 조회합니다. 점유 응답·실패 보고·heartbeat·결과 업로드·완료 보고가 불확실하면 오류로 종료하며 다음 작업을 점유하지 않습니다. Ctrl+C 또는 SIGTERM을 받으면 반복을 멈추고, 처리 명령 실행 중이었다면 종료 처리를 호출합니다. 정상·실패 종료 후에도 정리 함수를 거친 뒤 결과를 반환합니다. 연산 실패는 `retryable: false`로 보고하며, `--retryable` CLI 옵션은 지원하지 않습니다.

### 종료 처리와 서버 배포 전 확인

- Linux에서는 처리 명령을 별도 세션으로 실행하고, 중단 시 같은 프로세스 그룹에 SIGTERM을 보낸 뒤 남은 프로세스에 SIGKILL을 보냅니다. 부모가 먼저 종료돼도 같은 그룹의 하위 프로세스를 정리하도록 구현했습니다. 별도 세션으로 이탈한 프로세스나 Worker 자체의 강제 종료까지 보장하는 기능은 아닙니다.
- Windows에서는 `taskkill /T /F`를 사용합니다. 부모가 이미 종료된 경우 남은 고아 프로세스의 정리를 보장하지 않습니다. 과거 직접 자식만 종료하던 구현에서 손자 프로세스가 남았던 3회 관측과 현재 변경 후 검증을 구분합니다.
- Windows 로컬에서는 Linux 종료 API의 호출을 모의 검증했습니다. 실제 Linux GPU 서버에서의 하위 프로세스 종료 검증은 후속 작업입니다. 서버가 준비되면 COLMAP·학습 중 heartbeat 실패·중단·단계 시간 초과를 유도하고, 같은 `/work` 잠금을 다른 작업이 다시 획득하기 전에 이전 하위 프로세스가 종료됐는지 확인해야 합니다.
- 실제 OCI 원본 다운로드부터 PLY 업로드·웹 미리보기까지의 Linux GPU 서버 통합 검증, 간헐적 COLMAP 충돌 해결 효과와 시각 품질 평가는 후속 검증으로 남깁니다.

### 3D 장면 생성 명령

`build-3d-scene`은 `BANGPICK_INPUT_VIDEO`의 영상에서 `BANGPICK_OUTPUT_PLY`를 만드는 처리 명령입니다. `process-next`·`work-loop`의 `--` 뒤에 지정합니다.

```sh
.venv/bin/bangpick-worker process-next --work-dir ../outputs/worker -- "$PWD/.venv/bin/python" -m bangpick_worker build-3d-scene --matching {matching}
```

처리 명령은 작업 폴더에서 실행되므로 Python 경로는 절대 경로로 지정합니다. 위 명령은 백엔드가 매칭 방식을 주지 않으면 전수 매칭을 사용합니다. 로컬 실험에서 순차 매칭을 지정하려면 처리 명령의 `--matching sequential`을 명시합니다. 사용자 승인으로 매칭 방식을 변경해 재처리하는 서비스 흐름은 아직 구현하지 않았습니다.

1. 원본 프레임 사이의 움직임을 분석해 프레임을 동적으로 선택하고, FFmpeg로 원본 해상도 JPG를 `images/`에 추출합니다.
2. COLMAP으로 카메라 위치를 추정합니다(`colmap/`). `--matching`은 `exhaustive`(기본) 또는 `sequential`입니다.
3. Nerfstudio `splatfacto`로 학습하고(`3dgs/`) Gaussian Splat PLY를 내보냅니다.
4. PLY 검증 후 학습 좌표계의 카메라 설정과 바닥 평면을 계산해 `room.meta.json`을 저장하고, PLY와 JSON을 최종 출력 폴더로 배치합니다.
5. 같은 PLY로 `collision/room.collision.glb`를 생성합니다. 처리 명령이 성공하면 Worker가 PLY → GLB → JSON 순서로 업로드하고 완료를 보고합니다.

중간 결과는 출력 PLY와 같은 점유별 폴더 `<job-id>/attempts/<lease-id>/`에 남습니다. 실행 환경의 PATH에서 `ffmpeg`, `colmap`, `ns-train`, `ns-export`를 찾을 수 있어야 하고, 3DGS 학습에는 CUDA GPU가 필요합니다. [Runpod Worker 이미지](../infra/README.md#runpod-worker-이미지)에 이 도구가 포함됩니다. 실행 예와 환경은 [실험 0003](../docs/experiments/0003-worker-queue-local-video.md)·[0004](../docs/experiments/0004-exhaustive-3dgs-viewer.md)에 있습니다.

COLMAP이 선택한 모델에 등록한 이미지가 100장 미만이거나 전체의 20% 미만이면 학습 전에 중단합니다. **두 수치는 임시 기준이며 품질을 보장하는 값이 아닙니다.** [등록 기준 실험](../docs/experiments/0002-colmap-registration-criteria.md)을 바탕으로 다양한 입력에서 보완해야 하며, 연결 구간의 연속 미등록 장수를 추가 조건으로 사용할지는 후속 실험으로 판단합니다.

전처리·COLMAP·학습·내보내기에서 구분한 오류가 발생하면 출력 PLY와 같은 폴더에 `failure.json`의 `code`를 기록하고 종료 코드 1로 끝납니다. 등록 기준 미달일 때만 `matching`, `registeredImages`, `totalImages`를 추가합니다. `process-next`는 검사한 내용을 `processing-failed`로 보고하고 업로드·완료 보고를 진행하지 않습니다. 실패 파일이 없거나 형식이 잘못되면 상세 코드 없이 일반 처리 실패로 보고합니다. 허용 코드와 요청 조건은 [처리 실패 보고 계약](../contracts/README.md#처리-실패-보고)을 따릅니다.

### 충돌 메시 생성 함수

`src/bangpick_worker/collision_mesh.py`의 `generate_collision_mesh()`는 학습된 3DGS PLY를 SplatTransform으로 복셀화하고, 충돌 판정용 삼각형 메시를 생성합니다. 반환값은 `<output_dir>/room.collision.glb`의 `Path`입니다. `build-3d-scene`에서 메타데이터 생성 후 호출하며, 실패 보고와 OCI 업로드에 연결되어 있습니다. 실행 전에 `BANGPICK_SPLAT_TRANSFORM_SCRIPT`에 SplatTransform의 `bin/cli.mjs` 경로를 설정해야 합니다.

#### 실행 환경과 입력

- Node.js와 `@playcanvas/splat-transform`이 필요합니다. `splat_transform_script`에는 설치된 패키지의 `bin/cli.mjs` 경로를 전달합니다. `node_executable`은 PATH의 실행 파일 이름 또는 절대 경로입니다.
- 별도 로컬 충돌 실험에는 Node.js 24.14.1과 SplatTransform 3.13.1을 사용했습니다. 새 Python 함수의 실제 실행 및 Linux GPU 환경 검증은 아직 진행하지 않았습니다.
- 입력은 가우시안 속성이 포함된 3DGS PLY입니다. 함수는 파일 존재 여부와 첫 줄 `ply`를 확인합니다. 가우시안 속성과 데이터 크기 검증은 학습 단계의 검사와 SplatTransform 처리에 의존합니다.
- 출력 폴더는 아직 존재하지 않는 경로를 전달합니다. 기존 폴더가 있으면 `COLLISION_OUTPUT_EXISTS`로 중단합니다.

```python
from pathlib import Path

from bangpick_worker.collision_mesh import generate_collision_mesh

collision_glb = generate_collision_mesh(
    ply_path=Path("/work/job/attempt/room.ply"),
    output_dir=Path("/work/job/attempt/collision"),
    splat_transform_script=Path(
        "/opt/splat-transform/node_modules/@playcanvas/splat-transform/bin/cli.mjs"
    ),
)
```

경로는 배치 예시이며 실제 설치 위치와 작업 폴더에 맞춰 전달합니다.

#### 설정값

| 인자 | 기본값 | 역할과 적용 조건 |
| --- | --- | --- |
| `node_executable` | `node` | Node.js 실행 파일 이름 또는 절대 경로 |
| `voxel_size` | `0.05` | 복셀 한 칸의 크기. 모델 좌표 단위이며 실측 스케일 보정 전에는 미터로 해석하지 않음. 유한한 양수 필요 |
| `min_opacity` | `0.2` | 실제 불투명도가 이 값보다 높은 가우시안만 생성에 사용. 0 이상 1 미만 필요 |
| `timeout_seconds` | `300`초 | SplatTransform 명령 실행 제한. 유한한 양수 필요 |

복셀 크기와 불투명도는 기존 로컬 충돌 실험의 비교 설정을 초기값으로 사용합니다. 300초는 입력 규모별 측정 전의 초기 상한입니다. 세 값 모두 모델별 품질과 배포 환경을 검증해 조정해야 합니다. 메시 생성 방식은 `--collision-mesh smooth`입니다.

#### 생성·정리와 결과 검사

출력 폴더의 상위 경로에 임시 작업 폴더를 만들어 `room.voxel.json`, 복셀 바이너리와 `room.collision.glb`를 생성합니다. 성공하면 검증한 GLB만 새 출력 폴더로 옮기며, 종료 시 복셀 중간 파일과 임시 폴더를 정리합니다. 실행 로그도 임시 파일로 받아 메모리에 계속 쌓이지 않도록 처리합니다. 명령 실패 시 로그 끝부분을 오류 설명에 포함합니다.

GLB에는 파일 종류·버전·전체 크기를 담은 헤더, 메시 구성과 바이너리 위치를 설명하는 JSON 청크, 실제 좌표·인덱스를 담은 바이너리 청크가 포함됩니다. JSON은 GLB 내부에 저장되므로 별도 JSON 파일을 준비할 필요가 없습니다.

`_validate_collision_glb()`는 헤더와 파일 크기, 청크 길이, 내장 버퍼의 크기, 삼각형 메시와 좌표·인덱스 accessor의 기본 형식 및 개수를 확인합니다. 모든 accessor의 바이너리 범위를 검사하는 완전한 glTF 검증기는 아닙니다. 실제 벽 위치와 통로 품질은 시작점·벽·가구·문·바닥을 뷰어에서 별도로 확인해야 합니다.

| 오류 코드 | 상황 |
| --- | --- |
| `INVALID_COLLISION_SETTINGS` | 복셀 크기·불투명도·시간 설정이 허용 범위를 벗어남 |
| `COLLISION_PLY_NOT_FOUND`, `INVALID_COLLISION_PLY` | 입력 파일 누락 또는 PLY 첫 줄 검사 실패 |
| `COLLISION_OUTPUT_EXISTS` | 출력 폴더가 이미 존재함 |
| `SPLAT_TRANSFORM_NOT_FOUND`, `NODE_NOT_FOUND` | 외부 도구 경로 또는 실행 파일 확인 실패 |
| `COLLISION_MESH_TIMEOUT`, `COLLISION_MESH_COMMAND_FAILED` | 외부 명령 시간 초과 또는 비정상 종료 |
| `COLLISION_GLB_NOT_FOUND`, `INVALID_COLLISION_GLB` | 결과 누락 또는 GLB 기본 구조 검사 실패 |

PLY에 남은 노이즈는 충돌 메시에도 포함될 수 있습니다. 현재 함수는 불투명도 필터를 적용하며, 군집 제거·통로 보정·자동 시작점 생성은 포함하지 않습니다.

### 장면 메타데이터와 바닥 추정

`scene_metadata.py`는 학습 중 생성한 Nerfstudio 설정으로 카메라 좌표를 다시 계산하고, `floor_plane.py`는 내보낸 PLY에서 바닥 평면을 추정합니다. 설정 파일이 정리되기 전에 실행하며, PLY·충돌 GLB·메타데이터는 같은 좌표계와 스케일을 사용합니다. JSON 필드와 평면의 정의는 [메타데이터 계약](../contracts/README.md#메타데이터-파일)에 있습니다.

| 결과 | 생성 규칙과 한계 |
| --- | --- |
| `up` | Nerfstudio의 `up` 정렬을 전제로 `[0, 0, 1]` 사용. 실제 바닥의 법선과 같다는 보장은 없음 |
| `startCamera` | 학습에 사용한 카메라 순서의 중앙 부근에서 수평 시선을 정할 수 있는 카메라를 선택. 위치·정면 방향·원본 이미지 이름 기록. 충돌 없는 시작점이나 최적 시점을 보장하지 않음 |
| `floor` | PLY의 가우시안 중심으로 RANSAC 후보를 찾고 인라이어에 SVD로 평면을 다시 맞춤. 충분한 지지점이 없으면 `null`로 저장하고 계속 진행 |

바닥 추정에는 `plyfile>=1.0,<2`가 필요하며 Worker 패키지 의존성으로 설치됩니다. 아래 전용 Python을 쓰면 그 환경에도 `plyfile`이 있어야 합니다. PLY의 opacity 로짓을 실제 불투명도 기준으로 비교해 0.2 초과만 사용하고, 축별 양끝 0.5%와 높이 기준 상위 65%를 제외합니다. 장면 범위 대각선의 0.004배를 거리 허용치로 사용하며, 그 두 배 크기의 복셀에 점이 3개 이상 있는 후보를 남깁니다. 원본 PLY를 삭제하거나 변형하는 처리는 아닙니다.

| 추정 설정 | 현재 값과 의미 |
| --- | --- |
| 후보 표본 수 | 최대 20,000개, 고정 난수 시드 87 |
| RANSAC 반복 | 400회 |
| 최소 지지점 | 200개이면서 표본 후보의 15% 이상 |
| 허용 기울기 | `up`과 30도 이하 |
| 카메라 위치 조건 | 촬영 카메라의 90% 이상이 후보 평면보다 거리 허용치 이상 위에 있어야 함 |

이 값들은 초기 추정 설정이며 여러 방에서 정확성을 검증한 품질 기준이 아닙니다. 낮은 가구나 재구성 왜곡을 바닥으로 잘못 판단할 수 있습니다. `Floor estimation: ...s` 로그로 소요 시간을 남기며, 대표 PLY와 다른 장면에서 기울기·시각적 정렬·실패 시 대체 동작을 최종 검증해야 합니다. 라이브러리 누락·잘못된 PLY 등 실행 오류는 `SCENE_METADATA_FAILED`로 전달하고, 바닥 후보를 찾지 못한 경우의 `floor: null`과 구분합니다.

#### 메타데이터 전용 Python (선택)

메타데이터 생성은 학습 설정(`config.yml`)을 읽기 위해 `yaml`과 `nerfstudio.engine.trainer.TrainerConfig`, 바닥 추정을 위해 `numpy`·`plyfile`을 불러옵니다. 기본값은 Worker와 같은 Python에서 생성하므로 Runpod·Linux처럼 한 환경에 Worker와 Nerfstudio를 함께 설치했다면 설정할 것이 없습니다.

Worker(Python 3.11 이상)와 Nerfstudio를 서로 다른 Python 환경에 두고 PATH로 `ns-train`·`ns-export`만 연결했다면, `BANGPICK_SCENE_METADATA_PYTHON`에 Nerfstudio 환경의 Python 실행 파일 **절대 경로**를 지정합니다. 이 값이 있으면 메타데이터 생성만 그 Python의 하위 프로세스로 실행하고, 큐·다운로드·전처리·COLMAP·업로드는 기존 Worker Python에 그대로 둡니다.

- 하위 프로세스는 Worker 패키지를 설치하지 않고 패키지 폴더의 `scene_metadata.py`·`floor_plane.py`·`json_files.py`만 불러옵니다. 이 세 파일은 Python 3.10에서도 동작하도록 유지하며, 테스트가 불러온 모듈 목록과 3.10 문법을 확인합니다. `python -I -X utf8`로 실행해 `PYTHONPATH`·사용자 site-packages·현재 폴더를 섞지 않고, Windows 코드페이지와 관계없이 UTF-8로 로그를 받습니다.
- 이번 학습의 `config.yml`, 검증한 PLY, `room.meta.json` 출력 경로를 인자 리스트로 넘기므로 경로에 공백이 있어도 됩니다. 카메라 방향·시작 위치·바닥 계산은 기본 경로와 같은 함수를 사용하고 결과 위치·형식도 같습니다.
- `BANGPICK_MEDIA_WORKER_TOKEN`은 하위 프로세스 환경에서 제거합니다. 생성은 30분, 환경 검사는 5분 제한입니다. 시간 초과·중단 시 처리 명령과 같은 방식(Linux 프로세스 그룹, Windows `taskkill /T /F`)으로 프로세스 트리를 종료합니다. Windows venv의 `python.exe`는 실제 인터프리터를 자식으로 띄우는 런처라 직접 자식만 종료하면 남을 수 있기 때문입니다. 실패·시간 초과·형식이 맞지 않는 결과는 `SCENE_METADATA_FAILED`로 보고하고 남은 출력 파일을 지웁니다.

| 시점 | 검사 |
| --- | --- |
| `process-next`·`work-loop` 시작(작업 점유 전) | 처리 명령에 `build-3d-scene`이 있으면 검사합니다. 전용 Python을 지정했으면 그 Python에서, 지정하지 않았으면 처리 명령이 Worker와 같은 Python 경로일 때만 현재 Python에서 확인합니다. 검사는 짧은 하위 프로세스에서 실행해 Worker 프로세스에 torch·Nerfstudio를 상주시키지 않습니다. 실패하면 작업을 점유하지 않고 종료 코드 1로 끝납니다 |
| `build-3d-scene` 시작(프레임 추출 전) | 실제 사용할 인터프리터에서 위 모듈과 메타데이터 진입점을 불러옵니다. 실패하면 `failure.json`에 `SCENE_METADATA_FAILED`를 남기고 학습 전에 중단합니다 |

전용 Python을 지정했는데 경로가 상대 경로이거나 없거나 의존성이 빠졌으면, 실패한 인터프리터 경로와 불러오지 못한 모듈 이름을 메시지에 담고 다른 Python으로 자동 전환하지 않습니다. 경로가 맞는지는 Nerfstudio 환경에서 직접 확인할 수 있습니다.

```bat
REM Windows 예시: Worker는 gpu-worker\.venv(Python 3.11), Nerfstudio는 별도 환경
set "PATH=C:\path\to\nerfstudio-env\Scripts;%PATH%"
set "BANGPICK_SCENE_METADATA_PYTHON=C:\path\to\nerfstudio-env\Scripts\python.exe"
"%BANGPICK_SCENE_METADATA_PYTHON%" -I -X utf8 -c "import numpy, yaml, plyfile; from nerfstudio.engine.trainer import TrainerConfig; print('ok')"
.venv\Scripts\python.exe -m bangpick_worker work-loop --work-dir ..\outputs\worker -- "%CD%\.venv\Scripts\python.exe" -m bangpick_worker build-3d-scene --matching {matching}
```

conda 환경이면 Python이 `Scripts` 아래가 아니라 환경 폴더 바로 아래(`python.exe`)에 있습니다. 실제 Nerfstudio 환경에서 확인하려면 `BANGPICK_TEST_METADATA_PYTHON`에 같은 경로를 지정하고 `gpu-worker/`에서 `.venv\Scripts\python.exe -m unittest discover -s tests -p test_scene_metadata_python.py -v`를 실행합니다(지정하지 않으면 해당 테스트는 건너뜁니다).

현재는 PLY 검증 → 카메라 설정·바닥 추정·JSON 저장 → 충돌 GLB 생성을 순차 실행합니다. 메타데이터와 충돌 메시의 병렬 생성은 후처리 시간이 병목으로 확인될 때 검토할 후속 보완입니다. 프론트의 바닥 정렬 적용과 top-down 좌표 이미지 생성은 이 기능에 포함하지 않습니다.

메타데이터는 최종 `room.ply`와 같은 폴더의 `room.meta.json`으로 배치합니다. 수동 `upload`도 이 파일이 있으면 함께 올립니다. PLY 재업로드는 새 결과 키를 만들므로 GLB·JSON도 함께 재업로드해야 합니다. JSON 업로드까지 끝나고 완료 보고만 실패했다면 `complete`로 보고만 재시도합니다.

2026-12-11 로컬 검증에서 Worker 테스트 152개 중 140개 통과·12개 건너뜀, 백엔드 77개 중 73개 통과·4개 건너뜀으로 실패·오류는 없었습니다. Worker 건너뜀은 별도 실행하는 영상·매칭·GPU 실험 11개와 POSIX 종료 검사 1개이며, 백엔드는 실제 MySQL 환경이 필요한 4개입니다. 바닥 후보 부족 시 `null`, 기울어진 합성 평면, JSON 업로드 실패·수동 재시도, 완료 시 객체 크기 확인, 결과 초기화, 미리보기·공개 투어 읽기 URL과 실패 시 권한 회수를 검사했습니다.

기존 PLY 두 개에서도 바닥 추정을 실행해 후보 평면이 반환되고 원본 파일이 바뀌지 않음을 확인했습니다. 첫 장면은 보존된 입력·COLMAP 결과로 학습 당시의 파서 설정을 재구성해 카메라와 JSON을 생성했으며 약 1.34초, 다른 장면은 카메라 제약 없이 바닥 추정만 실행해 약 0.36초였습니다. 초기화·라이브러리 로딩 시간은 이 측정에서 제외했습니다. 실제 바닥과의 시각적 일치, 프론트 정렬 적용, 실제 OCI 송수신과 Linux GPU 서버 통합은 미검증입니다. 재학습은 실행하지 않았습니다.

### 움직임 기반 동적 프레임 추출

`extract_frames()`는 고정 시간 간격 대신 연속 원본 프레임의 움직임을 누적해 사진을 선택합니다. 움직임이 큰 구간에는 더 많은 사진을 배분하고, 반복되는 구간에서는 선택 간격을 늘립니다. Farneback 광학 흐름의 픽셀 변위 크기 중앙값을 사용하며, 실제 이동 거리나 시차를 측정하는 기능은 아닙니다. 카메라 회전이나 물체 움직임도 값에 영향을 줍니다.

| 설정 | 현재 값·역할 | 선정 근거와 한계 |
| --- | --- | --- |
| 분석 영상 크기 | 긴 변 320픽셀, 종횡비 유지·회색조 | 분석 비용을 줄이기 위한 실험 설정. 최적 크기를 검증한 것은 아니며, 크기를 바꾸면 픽셀 변위 기준도 함께 재검증해야 함 |
| 목표 사진 수 | 기본 `fps=9` × 첫·마지막 원본 프레임 사이의 시간 | 고정 9fps와 같은 규모로 비교한 실험을 참고함. 고정 간격 추출이나 사진 수 상한을 의미하지 않음 |
| 최소 선택 간격 | 0.05초 | 과도한 연속 선택을 제한함. 첫·마지막 프레임 보존 시 마지막 간격은 예외가 될 수 있음 |
| 최대 선택 간격 | 0.5초 | 움직임이 작아도 장시간 선택이 끊기지 않도록 함. 조건을 만족하는 다음 원본 프레임에서 선택하므로 실제 간격은 원본 프레임 간격만큼 넘을 수 있음 |
| 움직임 기준 | 목표 사진 수에 가까워지도록 탐색 | 선택 간격 조건을 우선하므로 목표와 실제 사진 수가 다를 수 있음 |
| JPG 출력 | 원본 해상도, `-q:v 2` | 분석용 축소는 JPG 해상도에 적용하지 않음. HDR 톤매핑·흐림 보정은 추가하지 않음 |

선택 간격과 분석 크기는 [동적 추출 실험 0012](../docs/experiments/0012-motion-adaptive-frame-selection.md)의 설정을 사용합니다. [같은 사진 수 비교 0013](../docs/experiments/0013-fixed9-vs-motion-frame-selection.md)에서는 대표 영상 1건에서 고정 9fps보다 등록 사진이 늘었으나, 여러 입력에서의 최적값이나 일반적인 품질 개선을 보장하는 결과는 아닙니다. 선명도 기반 교체는 [실험 0014](../docs/experiments/0014-blur-candidate-connectivity-guard.md)에서 보류했으며 현재 기능에 포함하지 않습니다.

분석용 픽셀·로그와 선택 필터 파일은 작업 디스크의 임시 폴더에 만들고 종료 시 정리합니다. JPG는 선택 장수와 실제 생성 장수가 일치하는지 검사한 뒤 `images/`로 옮깁니다. 실패하면 불완전한 JPG를 최종 폴더로 남기지 않습니다. CSV 등 검토용 파일은 생성하지 않습니다. 원본 전체를 축소 디코딩한 자료를 임시 디스크에 저장하므로 입력 길이에 따른 디스크 사용량과 처리 시간도 확인해야 합니다.

NumPy·OpenCV는 `pyproject.toml`에서 설치합니다(`numpy>=1.26,<3`, `opencv-python-headless>=4.10,<5`). **동적 추출에는 FFmpeg 7.0 이상이 필요합니다.** 필터 파일을 읽는 `-/filter:v` 문법은 FFmpeg 7.0에서 추가됐습니다. 실제 프레임 추출은 Windows의 FFmpeg 9.0.2와 Linux의 FFmpeg 7.1.6에서 검증했습니다. [FFmpeg 7.0 변경 이력](https://github.com/FFmpeg/FFmpeg/blob/n7.0/Changelog)

전처리는 임시 폴더를 만들거나 영상을 디코딩하기 전에 `ffmpeg -version`을 확인합니다(조회 제한 10초, 전처리 전체 30분 예산에 포함). 7.0 미만이거나 숫자로 버전을 판별할 수 없는 빌드는 `INVALID_PREPROCESS_SETTINGS`와 안내 문구로 중단합니다. 버전 문자열이 없는 개발 빌드는 지원 여부를 추측하지 않고 버전이 명시된 배포본을 사용하도록 안내합니다. FFmpeg 미설치·조회 시간 초과·조회 실행 실패도 기존 오류 코드로 구분합니다. 운영 서버에서는 OS 기본 패키지가 요구 버전을 충족하는지 먼저 확인해야 합니다.

Windows 실험은 NumPy 1.26.4와 OpenCV 4.10.0(`opencv-python-headless 4.10.0.84`)을 사용했습니다. 전체 COLMAP·3DGS 실행은 Python 3.10.0 실험 환경에서 수행했고, Python 3.12.16에서는 Worker 설치와 기본 테스트, 실제 전처리를 확인했습니다. Linux에서 동적 추출로 얻은 프레임을 사용한 전체 COLMAP·3DGS 실행은 별도 검증이 필요합니다.

### 실패 보고와 수동 재시도

`process-next`는 처리 명령의 시작 실패·비정상 종료 또는 PLY 누락·기본 형식 오류를 `processing-failed`로 보고합니다. 원인을 확인하지 않은 연산 실패는 자동 재시도하지 않고 `retryable: false`로 보고해 `FAILED`로 종료합니다. 입력 전송의 일시 오류 재시도와 구분합니다. PLY 업로드나 완료 보고가 실패하면 작업을 재대기시키지 않고 점유 파일과 시도별 PLY를 보존합니다. 출력된 경로로 `upload <job-id> <PLY 경로> --work-dir ...`를 다시 실행하거나, 업로드가 끝났고 완료 응답만 실패했다면 `complete <job-id> --work-dir ...`를 사용합니다. 업로드 재실행은 새 URL을 요청하며 heartbeat가 기존 URL의 만료 시각을 연장하는 것은 아닙니다. `process-next`는 PLY의 존재·크기·첫 줄 `ply`만 확인하고, `train_3dgs`는 생성한 PLY의 가우시안 속성·크기를 추가 검사합니다. 어느 검사도 시각 품질을 보증하지 않습니다.

`download-next`에서 로컬 점유 파일 기록, 입력 URL 요청 또는 원본 다운로드가 실패하면 점유 ID로 `input-failed`를 보고합니다. 일시 오류는 백엔드가 30초·60초 뒤 재시도하도록 대기시키고, 세 번째 실패나 다시 받아도 해결되지 않는 응답 오류는 `FAILED`로 기록합니다. 이때 명령은 오류로 종료합니다. `QUEUED`로 돌아간 작업은 대기 시간이 지난 뒤 `download-next`로 다시 가져올 수 있습니다. 입력 URL 요청·다운로드 후 실패 보고까지 실패했다면 점유 파일을 보존하므로 출력된 작업 ID로 `download <job-id> --work-dir ...`를 재시도할 수 있습니다. 점유 파일 기록 자체가 실패하고 실패 보고도 확인되지 않았다면 출력된 작업 ID로 백엔드 상태를 확인하고, 이전 실행이 없는 것을 확인한 뒤 만료 작업 수동 복구 절차를 따릅니다. 작업 ID를 직접 지정한 `download` 명령은 자동 실패 보고를 하지 않습니다.

`lease` 파일에는 마지막으로 받은 점유 ID가 남습니다. 일반 `download <job-id>`는 이 ID로 현재 점유의 원본 읽기 URL을 다시 요청합니다. 실패 보고로 작업이 `QUEUED`로 돌아간 뒤에는 이전 ID로 요청하면 `409`를 받습니다. 재시도 대기 시간이 지났고 이전 실행이 끝났다면 `download <job-id> --new-lease`로 해당 작업의 새 점유를 명시적으로 요청할 수 있습니다. 이 명령은 기존 파일의 ID 대신 `leaseId: null`을 보내고, 새 점유가 성공하면 파일을 새 ID로 덮어씁니다. 작업이 아직 대기 중이 아니거나 재시도 시각 전이면 백엔드가 거부하며 기존 점유 파일은 유지됩니다. 작업 ID를 직접 지정하는 수동 점유에는 대기열 순서가 적용되지 않습니다.

만료된 `PROCESSING` 작업은 `--new-lease`로도 새 점유를 받을 수 없습니다. 이전 실행의 종료를 확인한 운영자가 [백엔드의 수동 복구 절차](../backend/README.md#만료-작업-수동-복구)를 수행해야 합니다. Worker 토큰으로 복구 API를 호출할 수 없습니다.

`heartbeat`는 저장된 점유 ID로 백엔드에 한 번 갱신을 요청하고 새 만료 시각을 출력합니다. 이미 만료된 점유는 갱신할 수 없습니다.

`run-process`는 이미 다운로드해 점유한 작업에 대해 `--` 뒤의 **신뢰할 수 있는 로컬 명령**을 작업 폴더에서 실행합니다. 실행 직전에 heartbeat를 보내고, 명령이 살아 있는 동안 60초마다 다시 보냅니다. 명령에는 Worker API 토큰을 환경 변수로 전달하지 않습니다. 같은 호스트에서 같은 `--work-dir`를 사용하는 명령은 파일 잠금으로 동시에 실행되지 않습니다. 처리 명령이 끝나면 감시도 끝나므로 이후 PLY 업로드와 완료 보고는 별도로 실행해야 합니다.

처리 명령을 시작하지 못했거나 0이 아닌 코드로 끝나면 `run-process`도 `retryable: false`로 처리 실패를 보고합니다. `--retryable`을 사용하던 기존 실행 명령은 이 옵션을 제거해야 합니다. 실패 보고 응답을 받지 못했다면 **처리 명령이 실제로 멈춘 것을 확인한 뒤** `processing-failed <job-id> --work-dir ...`로 상세 코드 없는 일반 실패 보고를 다시 요청할 수 있습니다. 상세 코드로 이미 처리된 보고는 같은 종류·코드로 재전송해야 중복 적용 없이 확인할 수 있으며, 수동 명령은 그 상세 코드를 복원하지 않습니다. 사용자 승인·검증된 보완 방법에 따른 재처리와 원본 개선 안내는 후속 작업입니다.

heartbeat 실패나 중단 시에는 프로세스 종료 처리를 호출하지만, 점유 상태나 하위 프로세스 정리가 불확실하면 실패를 자동 보고하지 않고 작업이 `PROCESSING`에 남을 수 있습니다. 정리 함수에서 오류가 나면 성공으로 반환하거나 다음 작업을 점유하지 않습니다. `process-next`는 점유 전부터 완료 보고까지 잠금을 유지하고, `download-next`·`download`·`upload`·`complete`도 각 명령 실행 중 같은 잠금을 사용합니다. 다른 작업 디렉터리나 GPU 호스트의 실행은 이 잠금으로 제한되지 않습니다. 백엔드 전체의 GPU 동시 실행 수 제한은 별도 작업입니다.

초기 한 GPU 배포의 실행 수와 작업 디렉터리 규칙은 [인프라 안내](../infra/README.md#worker-컨테이너)를 따릅니다. 파일 잠금은 같은 디렉터리를 쓰는 별도 프로세스 사이에서도 작업 점유 전에 적용되지만, 유휴 `work-loop` 프로세스가 하나뿐임을 보장하지는 않습니다.

작업 폴더·실제 모델·개발용 토큰을 커밋하지 않습니다. 이미 PLY 업로드가 끝났는데 완료 응답만 실패했다면 `complete <job-id> --work-dir ../outputs/worker`를 실행합니다. PLY 업로드가 실패했다면 `upload`를 재실행해 새 URL을 받습니다.

백엔드 API와 Worker는 JSON을 주고받고, 파일은 Worker가 OCI와 HTTPS로 직접 전송합니다. Worker에 OCI 키를 복사하거나 수신 포트를 열 필요는 없습니다. [전송 계약](../contracts/README.md#영상ply-전송) 참고.

### 단계별 실행 시간 제한

| 단계 | 현재 상한 | 근거·상태 |
| --- | --- | --- |
| 동적 전처리 전체 | 30분 | 움직임 분석·프레임 선택·JPG 추출이 공유하는 상한. 입력 규모별 검증 전 초기 상한 |
| COLMAP 특징점 추출·매칭·mapper | 각 명령 30분 | 대표 입력 외 검증 전 임시 상한. 매칭 도움말 조회는 30초 |
| 3DGS 학습 | 1시간 | 아래 사용자 보고 시간과 처리 변동을 고려한 초기 상한 |
| PLY 내보내기 | 30분 | 단독 실측 전 임시 상한 |

시간 초과 시 단계별 오류 코드로 보고합니다. 전처리는 분석부터 JPG 추출까지 남은 시간을 공유하고, COLMAP·학습·내보내기는 각 외부 명령에 상한을 적용합니다. 전체 큐 처리 시간을 하나의 상한으로 제한하지는 않습니다. `subprocess.run`의 직접 자식 종료와 supervisor의 프로세스 그룹 정리를 조합하지만, 실제 Linux 환경의 하위 프로세스 종료 보장은 위 후속 검증이 필요합니다.

시간 제한은 정상 처리 시간을 바탕으로 여유를 두어 상한을 설정하는
AWS Batch 공식 문서의 예시를 참고함.
해당 문서는 정상적으로 15분이 걸리는 작업에 30분 제한을 두는 사례를 설명하며,
모든 작업에 적용할 고정 시간이나 배수를 권장하지는 않음.

3DGS 학습은 사용자 보고 기준 로컬 GPU에서 약 22~25분,
RTX 4090 Worker 서버에서 약 18분이 소요되어,
처리 시간 변동을 고려한 초기 운영 상한을 1시간으로 선정함.
이 값은 AWS나 Nerfstudio의 권장 제한 시간이 아니며,
배포 환경과 입력 규모별 측정을 통해 재검증함.

PLY 내보내기 30분은 단독 실측 근거가 확보되기 전의 임시 상한임.
모델 로딩부터 PLY 저장 완료까지 측정한 뒤 조정함.

근거: [AWS Batch — Job timeouts](https://docs.aws.amazon.com/batch/latest/userguide/job_timeouts.html)

### 2026-12-08 동적 전처리 검증

| 검증 범위 | 실제 결과 |
| --- | --- |
| 동적 전처리 테스트 | 17개 통과. 기존 선택·장수·실패 정리 검사 13개에 FFmpeg 최소 버전·버전 판별 실패·조회 오류·분석 전 중단 검사 4개를 추가함 |
| 실제 FFmpeg 추출 | 위 테스트에 포함된 통합 테스트 2개에서 가로·세로·단일 프레임 영상의 원본 해상도 유지와 JPG만 생성됨을 확인. 잘못된 영상을 교체한 후 같은 경로로 재시도하는 상황도 확인 |
| 기존 단계 실패 테스트 | 9개 통과. 버전 조회와 JPG 추출의 오류 검증을 분리함 |
| Python 3.12.16 전체 회귀 테스트 | 총 102개 중 91개 통과, 11개 건너뜀, 실패·오류 0개. 위 테스트 수를 포함한 합계 |
| Python 3.12.16 대표 영상 전처리 | JPG 743장, 28.6초. 원본 해상도 1080×1920 유지. 이전 Python 3.10 전체 실행의 JPG 743장과 SHA-256이 모두 일치함. CSV·남은 임시 폴더 없음 |

Python 3.12 대표 영상 전처리 비교는 버전 검사 추가 전 수행했으며, 검사 추가 후에는 전체 기본 테스트와 짧은 영상의 실제 추출을 다시 확인했습니다. 전체 테스트에서 건너뛴 11개는 별도 실행 변수를 켜야 하는 대표 영상·HDR·매칭·GPU 비교 실험입니다.

**대표 영상 전체 실행도 별도로 완료했습니다.** 커밋 `e8efcc0`의 기능 코드로 `process-next` → 실제 전처리 → 실제 COLMAP → 실제 Splatfacto 학습 → PLY 내보내기를 실행하고, 부모 프로세스의 업로드·완료 보고 연결을 확인했습니다. 백엔드·스토리지는 모의 처리했습니다.

| 대표 영상 전체 실행 항목 | 실제 결과 |
| --- | --- |
| 동적 JPG 추출 | 743장 |
| 선택 COLMAP 모델 등록 | 574장, 77.3% |
| 3DGS 학습 | 20,000스텝 완료 |
| 최종 PLY | 169,633,097바이트(약 162MiB), 가우시안 속성·파일 크기 검사 통과 |
| 전체 소요 시간 | 1,813.63초(약 30분 14초) |
| 테스트 결과 | 대표 영상 통합 테스트 1개 통과, 실패·오류·건너뜀 0개 |
| 실행 환경 | Windows, Python 3.10.0, FFmpeg 9.0.2, COLMAP 3.12.0, Nerfstudio 1.1.5, PyTorch 2.4.0+cu124, gsplat 1.4.0+pt24cu124 |
| 로컬 결과 묶음 식별자 | `adaptive-validation-20261208-035216`의 `status.json`, 실행 로그, 최종 PLY |

전체 실행은 이번 FFmpeg 사전 검사 추가 전의 결과이며, 추가 후 전체 학습을 반복한 결과로 해석하지 않습니다. 원본·모델·개인 로컬 경로는 Git에 올리지 않습니다. 실제 OCI 송수신·Linux 서버·웹 뷰어 시각 품질·실측 정확성은 이번 검증 범위가 아닙니다. 새로운 전처리 구현은 분석용 임시 디스크를 사용하므로 기존 실험의 처리 시간을 그대로 적용하지 않습니다.

전처리와 단계 실패 테스트만 실행하려면 `gpu-worker/`에서 다음 명령을 사용합니다. 실제 추출 테스트에는 PATH에서 찾을 수 있는 FFmpeg 7.0 이상이 필요하며, FFmpeg가 없으면 해당 2개 통합 테스트는 건너뜁니다. 구버전이 설치된 경우에는 건너뛰지 않고 요구 조건 미충족으로 실패합니다.

```sh
python -m unittest discover -s tests -p test_preprocess.py -v
python -m unittest discover -s tests -p test_stage_failures.py -v
```

### B00 Instrumented Baseline

`process-next`, `work-loop`, 독립 `build-3d-scene`에서 `--experiment-config` 또는 `BANGPICK_EXPERIMENT_CONFIG`로 켭니다. 설정 파일 경로는 CLI가 우선하며, JSON의 상대 `root`는 파일의 부모 디렉터리를 기준으로 해석합니다. 서비스 실행은 내장 `build-3d-scene` 처리 명령을 사용합니다.

일반 작업은 움직임 기반 동적 추출을 사용하며 FFmpeg 7 이상이 필요합니다. 실험 설정을 적용한 작업은 고정 FPS 경로로 실행됩니다. 실험 파일에 추출 값을 생략하면 6 FPS와 JPEG 품질 2를 사용합니다. [실측 B00 실행 환경](../docs/experiments/0016-runpod-service-b00.md#실행-환경)

```json
{
  "root": "/workspace/experiments",
  "job_id": "11111111-1111-4111-8111-111111111111",
  "profile": true,
  "preserve_artifacts": true,
  "min_free_mib": 10240
}
```

`job_id`를 실제 테스트 Job ID로 바꿉니다. 기본값은 모든 작업입니다. 큐 점유 순서는 백엔드가 정하므로 B00은 다른 작업이 없는 개발 큐에서 실행합니다. `min_free_mib`의 기본값은 0이며, 예시의 10 GiB는 실측 요구량이 아닙니다. 남은 공간이 설정값보다 작으면 증거를 불완전으로 표시하고 Worker 작업 경로에서 처리를 시도합니다.

| 설정 | 생략 시 적용 |
| --- | --- |
| `fps`, `jpeg_quality` | 6, 2 |
| `matching`, `single_camera`, `max_num_matches` | `exhaustive`, `true`, 12000 |
| `camera_model`, `sift_max_num_features`, `sift_peak_threshold` | 설치된 COLMAP 기본값 |
| `max_iterations`, `downscale_factor` | 20000, 1 |
| `seed`, `camera_optimizer`, `scale_regularization` | 설치된 Nerfstudio 기본값 |
| `densify_grad_thresh`, `densify_size_thresh`, `stop_split_at`, `cull_alpha_thresh`, `cull_scale_thresh` | 설치된 Nerfstudio 기본값 |

실험 대상의 매칭은 백엔드 명시값 → 명시한 `--matching` → JSON `matching` → `exhaustive` 순입니다. `{matching}`은 자리표시자이며 CLI 명시값으로 집계하지 않습니다. `profile`과 `preserve_artifacts`의 기본값은 `true`입니다.

RunPod 이미지 안에서 승인된 영상 작업 한 건을 처리합니다. API 주소와 Worker 토큰은 기존 환경 변수로 전달합니다.

```sh
bangpick-worker process-next --work-dir /workspace/bangpick-worker \
    --experiment-config /workspace/b00.json -- \
    /opt/bangpick-runtime/.venv/bin/python -m bangpick_worker build-3d-scene --matching '{matching}'
```

독립 실행은 `BANGPICK_INPUT_VIDEO`, `BANGPICK_OUTPUT_PLY`와 함께 `bangpick-worker build-3d-scene --experiment-config /workspace/b00.json`을 사용합니다.

```text
<root>/<job-id 또는 standalone>/<attempt-uuid>/
├── manifest.json, environment.json
├── input/source.<mp4|mov|webm>
├── images/frame_*.jpg
├── colmap/
│   ├── database.db, images.txt, summary.json
│   └── sparse/<model>/{cameras,images,points3D}.bin
├── registration-coverage.json
├── training/
│   ├── scene/splatfacto/train/
│   │   ├── config.yml, dataparser_transforms.json, events.out.tfevents.*
│   │   └── nerfstudio_models/step-*.ckpt
│   └── dataset.json, metrics.json, replay-config.yml       # 수집 후
├── export/room.ply
├── profiling/{gpu,system}.csv
├── stage-timing.json                                     # 수집 후
└── logs/
    ├── worker.jsonl, ffmpeg.log
    ├── colmap_feature_extraction.log, colmap_matching*.log, colmap_mapping.log
    └── training_help.log, training.log, export.log
```

학습은 5,000스텝 간격과 마지막 체크포인트를 보존합니다. Nerfstudio 1.1.5에서 20,000회의 마지막 스텝은 19,999입니다. 수집 시 최종 체크포인트의 스텝과 Gaussian 수, TensorBoard의 기본 `Train Metrics Dict/gaussian_count`, PLY 헤더의 점 수를 확인합니다. 학습 wall-clock에는 체크포인트 저장과 로깅이 포함됩니다. 저장 시간의 독립 실측값은 `null`로 기록하며 파일별 크기, export 시간, 수집 시간을 제공합니다.

Manifest에는 서비스·재구성·증거 상태를 각각 기록합니다. 같은 파일시스템에서 원본과 PLY는 하드링크로 재사용하고, 지원되지 않으면 복사합니다. 실패·시간 초과 중 생성된 부분 파일과 로그도 회수할 수 있습니다. 작업 중 디스크가 가득 차면 필요한 재구성 쓰기 자체가 실패할 수 있습니다. 등록 공백의 시간은 첫 JPG에 상대적인 FFmpeg 출력 프레임 간격으로 계산합니다. GPU CSV는 약 1초 간격의 장치 전체 샘플이며, VRAM은 MiB, 전력은 W, 온도는 °C입니다. PyTorch 프로세스 peak와 Pod 과금은 샘플에 포함되지 않습니다.

#### 수집과 검증

작업 종료 후 같은 Nerfstudio·PyTorch·TensorBoard 환경에서 수집합니다. `EXPECTED_SHA256`에는 실행 전 승인된 원본에서 계산한 값을 지정합니다.

```sh
bangpick-worker experiment-collect "$ATTEMPT" --expected-input-sha256 "$EXPECTED_SHA256"
bangpick-worker experiment-verify "$ATTEMPT"
```

수집은 원본·JPG 메타데이터, 파일 목록·크기·SHA-256, 실제 설정으로 재생성한 train/val 목록과 카메라 내·외부 파라미터를 저장합니다. 재생성한 변환은 학습 시점에 저장한 변환과 대조합니다. `dataset.json`의 카메라와 PLY는 같은 Nerfstudio 정규화 월드를 사용하며 카메라는 OpenGL 축을 사용합니다. 두 명령의 종료 코드 2는 증거 불완전입니다. 검증 명령의 종료 코드 1은 내용 불일치 또는 읽기 실패입니다. 강제 중단으로 Manifest가 닫히지 않았다면 프로세스 종료를 확인한 뒤 `experiment-collect --stopped "$ATTEMPT"`를 사용합니다.

회수한 Attempt 루트에서 `training/replay-config.yml`은 상대 경로로 데이터와 체크포인트를 읽습니다. 동일한 런타임에서 `ns-render dataset --load-config training/replay-config.yml --split test --rendered-output-names rgb gt-rgb --output-path /private/eval`로 평가 프레임을 렌더링할 수 있습니다. 렌더링 결과는 회수본 밖에 저장합니다. 수집·렌더링에는 신뢰하는 Worker가 생성한 설정과 체크포인트를 사용합니다. [RunPod 실행 전 확인과 회수](../infra/README.md#b00-실행-전-확인과-회수)

### 현재 확인한 실행 범위

COLMAP 기본값은 [매칭 비교 실험](../docs/experiments/README.md)을 근거로 전수 매칭을 사용합니다. COLMAP 3.12.0은 Windows 대표 영상 1건에서 큐 실행을 통한 카메라 추정·20,000스텝 학습·PLY 생성과 모의 업로드·완료 보고를 통과했습니다. 기존 3.11.1 설치를 교체하거나 운영 버전을 확정한 것은 아닙니다. 실행 명령은 PATH에서 찾은 COLMAP을 사용하므로 배포 시 버전과 실행 파일 경로를 확인해야 합니다. 상세 결과와 충돌 원인 가설의 한계는 [실험 0010](../docs/experiments/0010-colmap-version-comparison.md)에 기록합니다.

로컬 자동 검증 결과와 실행 환경은 [개발 안내](../docs/development.md#2026-12-06-실패-처리와-대표-영상-검증)를 참고합니다. Worker 기본 테스트는 `gpu-worker/`에서 다음 명령으로 실행합니다.

```sh
python -m unittest discover -s tests -v
```

대표 영상 전체 실행은 `BANGPICK_RUN_GPU_TEST=1`, `BANGPICK_TEST_VIDEO`, `BANGPICK_TEST_WORK_DIR`를 지정한 뒤 다음 테스트만 선택합니다. FFmpeg·COLMAP·Nerfstudio와 학습 GPU가 필요합니다. 원본 영상은 로컬 파일로 대체하고 백엔드·스토리지 API는 모의 처리하므로 실제 OCI 검증은 아닙니다.

```sh
python -m unittest discover -s tests -p test_process_next.py -k test_process_next_builds_scene_from_local_video -v
```

HDR·Vocabulary Tree·NetVLAD 비교 등은 별도 실행 변수를 켜는 실험용 테스트입니다. 기본 테스트에서 건너뛰는 항목을 실행 성공으로 집계하지 않습니다.
