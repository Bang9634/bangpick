# 실험 기록

| 기록 | 증거 상태 | 핵심 내용 |
| --- | --- | --- |
| [0001 — 원룸 영상 재구성](0001-room-reconstruction.md) | 사용자 보고·첨부 환경표 | 학습·실내 탐색 성공 보고, 미촬영 영역 뭉개짐 |
| [0002 — COLMAP 순차·전수 매칭 비교](0002-colmap-registration-criteria.md) | 직접 실행 | 동일한 JPG 495장에서 등록률·처리 시간·연속 미등록 구간 비교 |
| [0003 — 대표 영상의 Worker 큐 실행](0003-worker-queue-local-video.md) | 직접 실행 | 순차 매칭에서 495장 중 2장 등록, 학습 전 중단과 실패 보고 확인 |
| [0004 — 전수 매칭 모델로 3DGS 학습 및 실내 뷰어 확인](0004-exhaustive-3dgs-viewer.md) | 직접 실행 | 등록 283장으로 20,000스텝 학습, PLY 생성 및 두 시점의 시각 품질 확인 |
| [0005 — COLMAP 순차 매칭의 비교 범위와 유사 이미지 검색](0005-colmap-sequential-pairing.md) | 직접 실행 | 실내 영상 2건으로 인접 프레임 범위와 유사 검색이 등록 장수·연속 미등록 구간에 미치는 영향 비교 |
| [0006 — 촬영 조건 3종의 순차·전수 매칭과 3DGS 비교](0006-capture-conditions-matching-3dgs.md) | 직접 실행 | 영상 3건×매칭 2종으로 PLY 6개 생성. 등록 수·처리 시간·학습 재개와 품질 한계 기록 |
| [0007 — HDR 영상의 톤매핑 적용 전후 COLMAP 비교](0007-hdr-tonemapping-colmap.md) | 직접 실행 | 순차·전수 각 조건 3회 비교. Hable 톤매핑의 특징점 증가가 등록 개선으로 이어지지 않음 |
| [0008 — 매칭 전략의 전체 비용 비교](0008-matching-strategies-total-cost.md) | 직접 실행 | 동일 JPG·SIFT DB로 네 조건 비교. 전수가 검색 결합보다 등록 수·전체 시간에서 유리 |
| [0009 — NetVLAD 상위 5장 검색과 SIFT·COLMAP 비교](0009-netvlad-top5-colmap.md) | 직접 실행 | 1회 결과는 전수보다 빠르지만 등록 33장으로 연결 범위 부족 |
| [0010 — COLMAP 3.11.1·3.12.0 전수 매칭 충돌과 실행 결과 비교](0010-colmap-version-comparison.md) | 직접 실행 | 버전별 3회 모두 정상 종료, 3.12.0 대표 영상의 PLY 생성·모의 보고 통과. 충돌 방지 효과는 미확정 |
| [0011 — 고정 6fps와 주변 선명 프레임 선택의 COLMAP 비교](0011-nearby-sharp-frame-selection.md) | 직접 실행 | 동일 495장으로 조건별 1회 비교. 선명도·특징점은 증가했으나 등록 283→277장, 전체 시간 증가로 기본 방식 변경 보류 |
| [0012 — 고정 6fps와 움직임 기반 동적 프레임 추출 비교](0012-motion-adaptive-frame-selection.md) | 직접 실행 | 고정 495장·동적 495장·동적 743장 비교. 같은 장수에서는 등록 감소, 장수 확대의 효과는 별도 대조 필요 |
| [0013 — 같은 743장의 고정 9fps와 동적 프레임 추출 비교](0013-fixed9-vs-motion-frame-selection.md) | 직접 실행·0012 동적 결과 재사용 | 고정 313장·동적 549장 등록. 같은 사진 수에서 연결 개선 관측, 조건별 1회로 일반화는 보류 |
| [0014 — 동적 추출의 흐림 후보 교체와 연결성 검사](0014-blur-candidate-connectivity-guard.md) | 직접 실행·기준 결과 재사용·사용자 육안 비교 보고 | 9장 교체 후 등록 549→537장, 시간 증가·육안 개선 불명확으로 적용 보류 |
| [0015 — Runpod 독립 재구성 환경](0015-runpod-standalone-reconstruction.md) | Historical Baseline · 로컬 GPU·Runpod 직접 실행 | RTX 4090 Pod에서 실영상 847장 중 456장 등록, 20,000스텝 학습 후 PLY 생성 및 5개 시점 렌더링 |
| [0016 — RunPod 서비스 B00 Instrumented Baseline](0016-runpod-service-b00.md) | RunPod·OCI·브라우저 직접 실행 | 847장 중 459장 등록, 20,000회 학습, 서비스 완료·실험 증거 검증 |
| [0017 — PLY 기반 충돌 메시 생성과 로컬 걷기 검토](0017-ply-collision-mesh-walkthrough.md) | 직접 실행·사용자 조작 보고 | 기존 PLY 6개에서 GLB 생성. 시작점·바닥·통로의 충돌 품질 한계 확인 |
| [0018 — 블러 후보 제외 후 실내 재구성 비교](0018-blur-removal-reconstruction.md) | 직접 실행·사용자 후보 검토 보고 | 743장 중 75장 제외 후 552장 등록·PLY 생성. 이동 품질 개선은 미입증 |
| [0019 — 충돌 메시 필터 세 가지 비교](0019-collision-filter-comparison.md) | 직접 실행 | 불투명도·크기/형태·작은 군집을 독립 비교. 메시 감소와 통로 개선을 구분 |
| [0020 — 신규 실내 영상 재구성과 충돌 뷰어 확인](0020-new-room-reconstruction-collision.md) | 직접 실행·사용자 관찰 보고 | 1,385장 중 1,033장 등록·PLY/GLB 생성, 시작점·시선 보완 후 일부 통로 막힘 확인 |
| [0021 — 통로 구간의 충돌 메시 보정](0021-local-passage-collision-repair.md) | 직접 실행·수동 구간 지정 | 충돌면 제거·평평한 바닥 추가로 두 지정 경로 통과 확인. 자동 통로 인식은 미구현 |
| [0022 — 수평 좌표 이미지 후처리와 벽 추정 검토](0022-top-down-projection-cleanup.md) | 직접 실행·사용자 이미지 비교 보고 | 자동 벽 추정 보류. 고정 높이·방향의 투영 이미지에서 외부 잡점 5,646개 정리 |

## B00 Instrumented Baseline

2026-12-08 B00 서비스 E2E를 완료했다. B01~B03은 B00의 입력, COLMAP 결과와 평가 카메라를 사용한다. [B00 실행 결과](0016-runpod-service-b00.md) · [Worker 실험 실행과 수집](../../gpu-worker/README.md#b00-instrumented-baseline)

| 비교 항목 | Historical Baseline (0015) | B00 기록 위치 |
| --- | --- | --- |
| 입력 | 실영상 MP4 1개, SHA-256 및 길이·해상도 기록 | 수집 Manifest에서 승인 원본 SHA-256과 실제 다운로드 SHA-256 대조 |
| GPU·환경 | RTX 4090, Ubuntu 24.04.5, CUDA 툴킷 12.8 | `environment.json`의 실제 GPU·드라이버·CUDA·OS와 이미지 다이제스트. 현재 Worker 이미지의 빌드 기준은 Ubuntu 22.04 및 CUDA 12.4 |
| 라이브러리 | FFmpeg 6.1.1, COLMAP 3.11.1, Nerfstudio 1.1.5, gsplat 1.4.0 | `environment.json`의 실제 도구 버전과 VCS 리비전. 서비스 이미지의 고정 FFmpeg는 7.1.6이며 기존 B00의 실측 환경은 [실험 0016](0016-runpod-service-b00.md#실행-환경)에 기록 |
| 설정 | 6 FPS·전수 매칭·20,000회. 당시 실제 `config.yml` 미보존 | Manifest의 명령·매칭 출처·설정, 실제 `config.yml`, `training/dataset.json`. 관측을 위해 5,000스텝 간격 및 최종 체크포인트 보존 |
| 서비스 | 독립 실행과 오프라인 렌더링 | Job 상태·Worker Attempt·OCI 전송과 웹 뷰어 실측 |

새 실험은 [템플릿](template.md)을 복사해 고유 번호와 이름을 붙입니다. 결과가 실패해도 입력·환경·명령·로그가 남으면 유효한 기록입니다.

원본 영상과 모델은 Git에 직접 넣지 않습니다. 접근 가능한 저장 위치·데이터 식별자·가능하면 파일 해시를 적고, 접근 권한이나 공간 촬영 동의를 확인합니다. 개인정보가 포함된 파일명·주소는 공통 문서에 기록하지 않습니다.

학습 성공, 시각적 품질, 웹 탐색, 이동 제한, 실측 정확성을 별도로 평가합니다. 초기 SfM 점 개수와 최종 가우시안 수를 혼동하지 않습니다. 단일 성공 사례를 전체 성공률로 표현하지 않습니다.
