# GPU Worker

Worker는 원본 영상과 결과 PLY를 전송하고, 로컬 처리 명령을 실행하는 동안 점유를 갱신하는 CLI입니다. 대기 중인 작업을 반복해서 처리하거나 한 건만 골라 처리할 수 있고, 작업 ID를 직접 지정할 수도 있습니다. 전송 및 감시 기능 자체에는 GPU가 필요하지 않습니다. 영상에서 3DGS PLY를 만드는 처리 명령은 [`build-3d-scene`](#3d-장면-생성-명령)입니다.

Python 3.11 이상에서 `pyproject.toml`이 있는 디렉토리에서 환경을 준비합니다.

```sh
python -m venv .venv
.venv/bin/python -m pip install -e .
```

Windows에서는 `.venv\Scripts\python.exe -m pip install -e .`를 실행하고, 아래의 `.venv/bin/bangpick-worker` 대신 `.venv\Scripts\python.exe -m bangpick_worker`를 사용합니다.

Worker 실행 환경에 `BANGPICK_API_URL`과 `BANGPICK_MEDIA_WORKER_TOKEN`을 지정합니다. API 주소는 `/api`로 끝나야 하고, 같은 컴퓨터 또는 터널의 루프백 주소만 HTTP를 허용합니다. 예를 들어 맥에서 백엔드를 켜고 윈도우에서 보호된 터널을 통해 맥의 8080으로 연결하면 Worker 주소는 터널의 로컬 포트가 됩니다. 원격 API 주소를 직접 사용하려면 HTTPS가 필요합니다.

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

1. FFmpeg로 영상에서 6 FPS JPG를 `images/`에 추출합니다.
2. COLMAP으로 카메라 위치를 추정합니다(`colmap/`). `--matching`은 `exhaustive`(기본) 또는 `sequential`입니다.
3. Nerfstudio `splatfacto`로 학습하고(`3dgs/`) Gaussian Splat PLY를 내보낸 뒤 출력 경로로 옮깁니다.

중간 결과는 출력 PLY와 같은 점유별 폴더 `<job-id>/attempts/<lease-id>/`에 남습니다. 실행 환경의 PATH에서 `ffmpeg`, `colmap`, `ns-train`, `ns-export`를 찾을 수 있어야 하고, 3DGS 학습에는 CUDA GPU가 필요합니다. [Runpod Worker 이미지](../infra/README.md#runpod-worker-이미지)에 이 도구가 포함됩니다. 실행 예와 환경은 [실험 0003](../docs/experiments/0003-worker-queue-local-video.md)·[0004](../docs/experiments/0004-exhaustive-3dgs-viewer.md)에 있습니다.

COLMAP이 선택한 모델에 등록한 이미지가 100장 미만이거나 전체의 20% 미만이면 학습 전에 중단합니다. **두 수치는 임시 기준이며 품질을 보장하는 값이 아닙니다.** [등록 기준 실험](../docs/experiments/0002-colmap-registration-criteria.md)을 바탕으로 다양한 입력에서 보완해야 하며, 연결 구간의 연속 미등록 장수를 추가 조건으로 사용할지는 후속 실험으로 판단합니다.

전처리·COLMAP·학습·내보내기에서 구분한 오류가 발생하면 출력 PLY와 같은 폴더에 `failure.json`의 `code`를 기록하고 종료 코드 1로 끝납니다. 등록 기준 미달일 때만 `matching`, `registeredImages`, `totalImages`를 추가합니다. `process-next`는 검사한 내용을 `processing-failed`로 보고하고 업로드·완료 보고를 진행하지 않습니다. 실패 파일이 없거나 형식이 잘못되면 상세 코드 없이 일반 처리 실패로 보고합니다. 허용 코드와 요청 조건은 [처리 실패 보고 계약](../contracts/README.md#처리-실패-보고)을 따릅니다.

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
| FFmpeg 프레임 추출 | 30분 | 입력 규모별 검증 전 임시 상한 |
| COLMAP 특징점 추출·매칭·mapper | 각 명령 30분 | 대표 입력 외 검증 전 임시 상한. 매칭 도움말 조회는 30초 |
| 3DGS 학습 | 1시간 | 아래 사용자 보고 시간과 처리 변동을 고려한 초기 상한 |
| PLY 내보내기 | 30분 | 단독 실측 전 임시 상한 |

시간 초과 시 단계별 오류 코드로 보고합니다. 현재 상한은 각 외부 명령에 적용되며, 전체 큐 처리 시간을 하나의 상한으로 제한하지는 않습니다. `subprocess.run`의 직접 자식 종료와 supervisor의 프로세스 그룹 정리를 조합하지만, 실제 Linux 환경의 하위 프로세스 종료 보장은 위 후속 검증이 필요합니다.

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

### B00 Instrumented Baseline

`process-next`, `work-loop`, 독립 `build-3d-scene`에서 `--experiment-config` 또는 `BANGPICK_EXPERIMENT_CONFIG`로 켭니다. 설정 파일 경로는 CLI가 우선하며, JSON의 상대 `root`는 파일의 부모 디렉터리를 기준으로 해석합니다. 서비스 실행은 내장 `build-3d-scene` 처리 명령을 사용합니다.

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
