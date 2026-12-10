# 보고서 그림

과제 보고서에 사용한 그림을 보관합니다. 각 그림은 **보고서 작성 시점의 스냅샷**입니다. 처음 그린 날짜는 2026-12-10이고, 그날 마지막 `main` 커밋은 `b2ae08f`(#86 병합)입니다. 일부 그림은 2026-12-11에 매물, 동적 프레임 추출, 충돌 GLB, 장면 메타데이터를 반영해 수정했고, 이때 기준은 `89f7d0f`(#96 병합)입니다. 현재 설계와 구현은 [시스템 설계](../architecture.md)·[서비스 간 계약](../../contracts/README.md)·[시각 자료](../diagrams/README.md)를 기준으로 합니다.

- `reconstruction-process-sequence.svg` 외에는 편집 원본(PUML 등)이 없는 완성 이미지이므로 `docs/diagrams/`의 재생성 규칙을 적용하지 않습니다. 고칠 때는 이미지를 교체합니다. 다시 그릴 그림은 `docs/diagrams/`에 PlantUML로 새로 만듭니다.
- 2026-12-11 수정본(아래 표의 ★)은 매물·충돌 GLB·장면 메타데이터를 포함합니다. 나머지 그림은 회원(`members`)과 재구성 작업(`media_jobs`) 범위까지만 다룹니다.
- 파일 이름은 영문 kebab-case로 짓고, 보고서 항목 ID(C-1, CD-02, SFR-021 등)가 있으면 앞에 붙입니다.

## 시스템·구성 요소

| 그림 | 파일 |
| --- | --- |
| 개발·배포 환경 구성 ★ | [dev-deploy-environment.png](figures/dev-deploy-environment.png) |
| 시스템 아키텍처 ★ | [system-architecture.png](figures/system-architecture.png) |
| 프론트엔드 아키텍처 ★ | [frontend-architecture.png](figures/frontend-architecture.png) |
| 백엔드 구성도 | [backend-components.png](figures/backend-components.png) |
| 백엔드 클래스 다이어그램(auth·media) | [backend-class-diagram.png](figures/backend-class-diagram.png) |
| GPU Worker 구조 ★ | [gpu-worker-architecture.png](figures/gpu-worker-architecture.png) |

## 데이터

| 그림 | 파일 |
| --- | --- |
| 회원과 작업의 논리적 소유 관계(물리 FK 없음) | [db-logical-ownership.png](figures/db-logical-ownership.png) |
| 물리 ERD(`members`·`media_jobs`) | [db-physical-erd.png](figures/db-physical-erd.png) |

## 백엔드 상세 클래스

| ID | 그림 | 파일 |
| --- | --- | --- |
| CD-02 | 인증 | [cd-02-authentication.png](figures/cd-02-authentication.png) |
| CD-03 | 미디어 작업 관리 | [cd-03-media-job-management.png](figures/cd-03-media-job-management.png) |
| CD-03b | 작업 저장 | [cd-03b-job-persistence.png](figures/cd-03b-job-persistence.png) |
| CD-04 | 스토리지 연동 | [cd-04-storage-integration.png](figures/cd-04-storage-integration.png) |

## 요청 흐름

| ID | 그림 | 파일 |
| --- | --- | --- |
| C-1 | 업로드부터 미리보기까지 전체 시퀀스 | [c-1-end-to-end-sequence.png](figures/c-1-end-to-end-sequence.png) |
| C-2 | 원본 영상 직접 업로드와 재구성 작업 등록 | [c-2-upload-and-job-registration.png](figures/c-2-upload-and-job-registration.png) |

## 재구성 파이프라인

| ID | 그림 | 파일 |
| --- | --- | --- |
| | 3차원 재구성 소프트웨어 구성 ★ | [reconstruction-software-pipeline.png](figures/reconstruction-software-pipeline.png) |
| | 3DGS 실내 재구성 단계(SFR-013~017) ★ | [3dgs-indoor-reconstruction-pipeline.png](figures/3dgs-indoor-reconstruction-pipeline.png) |
| SFR-013 | 동적 프레임 추출 ★ | [sfr-013-dynamic-frame-extraction.png](figures/sfr-013-dynamic-frame-extraction.png) |
| | 재구성 프로세스 시퀀스 ★ | [reconstruction-process-sequence.png](figures/reconstruction-process-sequence.png) · [SVG](figures/reconstruction-process-sequence.svg) |
| SFR-021 | 자동 실행 파이프라인 | [sfr-021-automatic-execution-pipeline.png](figures/sfr-021-automatic-execution-pipeline.png) |

## Worker 실행·점유와 실패 복구

| ID | 그림 | 파일 |
| --- | --- | --- |
| | 작업 점유 흐름 | [worker-job-claim-flow.png](figures/worker-job-claim-flow.png) |
| | Heartbeat 실행 관리 시퀀스 | [worker-heartbeat-sequence.png](figures/worker-heartbeat-sequence.png) |
| | Supervisor 자식 프로세스 감시 구조 | [worker-supervisor-process-monitoring.png](figures/worker-supervisor-process-monitoring.png) |
| SFR-022 | Lease·Heartbeat·만료 복구 시퀀스 | [sfr-022-lease-heartbeat-recovery-sequence.png](figures/sfr-022-lease-heartbeat-recovery-sequence.png) |
| | 실패와 재시도 상태 전이 | [job-failure-retry-states.png](figures/job-failure-retry-states.png) |
| | 실패 처리와 Lease 만료 복구 시퀀스 | [job-lease-expiry-recovery-sequence.png](figures/job-lease-expiry-recovery-sequence.png) |

## 현재 구현과 다른 표현

보고서용으로 단순화한 부분입니다. 구현 기준은 [계약](../../contracts/README.md#영상ply-전송)과 [시스템 설계](../architecture.md)를 따릅니다.

- `worker-job-claim-flow.png`는 점유 주기를 "2~5초"로, `PROCESSING`에서 타임아웃 시 `FAILED`로 바뀌는 것처럼 표현합니다. 실제로는 만료된 `PROCESSING` 작업을 자동으로 전환하지 않고, 운영자가 `recover-expired`로 복구합니다.
- `3dgs-indoor-reconstruction-pipeline.png`의 SFR-016 "Gaussian 정리(이상치 제거)" 단계는 Worker에 구현되어 있지 않습니다. 실제 `build-3d-scene`은 학습 후 PLY를 내보내고 가우시안 속성을 검사만 합니다.
- `system-architecture.png` 하단의 "PR #89 추가 기능(검토 중)" 표기는 작성 당시 상태입니다. PR #89는 이후 병합되었습니다.
- 수정하지 않은 `sfr-021-automatic-execution-pipeline.png`·`c-1-end-to-end-sequence.png` 등은 "6 FPS" 고정 추출, PLY만 업로드하는 흐름으로 그려져 있습니다. 현재 기본 `build-3d-scene`은 동적 프레임 추출을 쓰고(고정 6 FPS는 실험 설정 경로), 결과는 PLY → 충돌 GLB → 메타데이터 순서로 업로드합니다.
- `worker-supervisor-process-monitoring.png`는 감시 주기를 "예: 5초"로 표기합니다. 실제 Supervisor는 heartbeat 간격(60초)마다 자식 프로세스 종료를 기다립니다.
