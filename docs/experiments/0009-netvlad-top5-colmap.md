# 0009 — NetVLAD 상위 5장 검색과 SIFT·COLMAP 비교

- 날짜: 2026-12-04
- 작성자: skdks2525
- 상태: 완료 (정상 완료한 비교 결과 1회)
- 증거: 로컬 도구 직접 실행. 검색 벡터·사진 쌍 목록·매칭 DB·희소 모델·시간 기록으로 확인함.

## 목적과 판정 기준

[실험 0008](0008-matching-strategies-total-cost.md)의 Vocabulary Tree 결합은 전수매칭 대비 시간 이점을 보이지 않았음. 학습 기반 이미지 검색인 NetVLAD로 비교할 사진 쌍을 선택하면 전체 시간을 줄이면서 등록 범위를 유지할 수 있는지 확인함.

참고 논문 *Deep Geometry-Aware Camera Self-Calibration from Video*는 COLMAP 비교 실험에서 NetVLAD 유사도 상위 5장을 선택함. 이번에는 **이 검색 쌍 선택 방식을 적용하되 기존 COLMAP SIFT·mapper 설정을 유지**함. 논문의 전체 환경·특징점 매칭 구현·카메라 보정 정확도 평가를 그대로 재현한 것은 아님. [논문 본문 6쪽](https://openaccess.thecvf.com/content/ICCV2023/papers/Hagemann_Deep_Geometry-Aware_Camera_Self-Calibration_from_Video_ICCV_2023_paper.pdf#page=6)

등록 사진 수·연속 미등록 구간·모델 분리·검색을 포함한 전체 시간을 평가함. 카메라 정답 좌표가 없어 절대 위치 오차는 평가하지 않음. 3DGS·OCI·큐 통합은 실행하지 않음.

## 입력과 재현 환경

| 항목 | 조건 |
| --- | --- |
| JPG·SIFT | 실험 0008과 같은 톤매핑 미적용 JPG 495장·매칭 전 특징점 DB. 프레임별 SHA-256 목록 일치 확인 |
| 환경 | Windows, RTX 3070 Ti 8GB, Python 3.10.0, PyTorch 2.4.0+cu124, torchvision 0.19.0+cu124 |
| COLMAP | 3.11.1 CUDA, 단일 카메라, 매칭 상한 12,000, GPU 인덱스 0, mapper 기본 설정 |
| hloc | 공식 저장소 커밋 `c13273bd0ecc2917a35910fd843712a1c6243193`. 별도 실험 폴더에서 모듈 경로로 사용 |
| 모델 | 사전 학습된 `VGG16-NetVLAD-Pitts30K`, whitening 사용. 추가 학습 없음 |
| NetVLAD 입력 | hloc 기본 설정 `resize_max=1024`. SIFT 입력 JPG의 해상도를 변경한 것은 아님 |
| 검색 표현 | 최종 4,096차원, hloc 기본 float16 저장 |
| 검색 | 각 이미지 상위 5장, 자기 자신 제외, 순차 쌍 추가 없음 |
| Worker 코드 기준 | `318a760` 위 로컬 `tests/test_netvlad_matching.py` 및 공통 지표 판독 함수. 실험 변경분은 미커밋 |

### 가중치 확보

hloc의 기본 변환 가중치 서버 연결이 시간 초과돼 공개 미러의 고정 리비전을 사용함. 저자 MATLAB 원본은 hloc가 요구하는 구조체 형식이 아니어서 로딩 단계에서 실패했으며, 그 실행에는 매칭 결과가 없음. 변환 파일로 다시 실행해 최종 결과 1회를 확보함.

| 항목 | 값 |
| --- | --- |
| 다운로드 위치 | [공개 미러의 Pitts30K 변환 파일](https://huggingface.co/Realcat/imcui_checkpoints/blob/bd718ebf241e973becbe0cb2b3f3484409b2eda1/netvlad/Pitts30K_struct.mat) |
| 리비전 | `bd718ebf241e973becbe0cb2b3f3484409b2eda1` |
| SHA-256 | `a67d9d897d3b7942f206478e3a22a4c4c9653172ae2447041d35f6cb278fdc67` |
| 파일 크기 | 554,551,295바이트 |
| 확인 범위 | 미러의 LFS 메타데이터와 다운로드 파일 해시 일치. 접근하지 못한 원 서버 파일과의 바이트 일치는 독립 확인하지 못함 |

서비스 코드와 기존 설치 패키지는 수정하지 않음. hloc 코드와 모델은 별도 비공개 실험 폴더·캐시에 보관하며 Git에 넣지 않음.

## 실행 방법

1. 공통 JPG 해시 목록을 대조하고, 매칭 전 SIFT DB를 새 출력 폴더에 복사함.
2. 공식 `hloc.extract_features`의 `netvlad` 설정으로 모델을 로드하고 495장의 검색 벡터를 계산함.
3. `hloc.pairs_from_retrieval`로 각 이미지의 상위 5장을 선택함. 자기 자신을 제외하고 A–B와 B–A를 같은 쌍으로 합침.
4. 아래 COLMAP 명령으로 선택한 쌍만 SIFT 매칭·기하 검증하고 기본 mapper를 실행함. 출력 폴더는 먼저 생성함.

   ```bash
   colmap matches_importer --database_path "$DB" \
     --match_list_path "$PAIRS" --match_type pairs \
     --SiftMatching.gpu_index 0 --SiftMatching.max_num_matches 12000
   colmap mapper --database_path "$DB" --image_path "$IMAGES" --output_path "$SPARSE"
   ```

`gpu-worker/`에서 Worker 모듈과 COLMAP 경로를 준비하고 아래 변수를 지정함. hloc에 필요한 NumPy·SciPy·h5py·OpenCV·PyTorch 등은 이번 로컬 환경에 이미 있었음. 다른 환경에서 설치 없이 실행 가능하다는 뜻은 아님.

| 환경변수 | 값 |
| --- | --- |
| `BANGPICK_RUN_NETVLAD_TEST` | `1` |
| `BANGPICK_TEST_IMAGES` | 실험 0008의 JPG 폴더 |
| `BANGPICK_SHARED_FEATURE_RUN` | 실험 0008의 공통 DB·해시 목록·추출 시간 기록 폴더 |
| `BANGPICK_HLOC_DIR` | 위 커밋의 hloc 저장소 폴더 |
| `TORCH_HOME` | 실험용 모델 캐시 루트. 아래 `hub/netvlad/VGG16-NetVLAD-Pitts30K.mat`에 변환 모델 배치 |
| `BANGPICK_NETVLAD_CHECKPOINT` | 위 캐시의 변환 모델 파일 경로 |
| `BANGPICK_NETVLAD_SOURCE` | 실제 다운로드 주소. 결과 메타데이터에 기록 |
| `BANGPICK_TEST_WORK_DIR` | 비공개 결과 폴더 |

```bash
python -m unittest discover -s tests -p test_netvlad_matching.py -v
```

위 명령은 모델을 새로 학습하지 않으며 NetVLAD 추론·검색과 COLMAP만 실행함. 원본 영상 접근 없이 보존된 JPG·DB를 사용함. 입력과 산출물의 팀 공유 권한은 별도 확인해야 함.

## 결과

### 전수매칭과 비교

| 지표 | 전수매칭: 실험 0008 | NetVLAD 상위 5장+SIFT |
| --- | ---: | ---: |
| 비교한 고유 사진 쌍 | 122,265 | 1,473 |
| 검증된 쌍 | 4,024 | 1,174 |
| 가장 큰 모델 등록 | **283장 (57.2%)** | 33장 (6.7%) |
| 모델별 등록 | 283장 | 4장·33장 |
| 선택 모델 최장 연속 미등록 | **68장** | 240장 |
| 전체 처리 시간 | 85.490초 | **52.140초** |

전체 시간은 공통 SIFT 추출 12.735초를 양쪽에 포함한 값임. 전수 기준을 이번에 다시 실행하지 않고 동일 JPG·특징점의 기존 측정값을 사용함. 다운로드·코드 확보·입력 해시 검사·DB 복사·결과 분석·영상 추출은 제외함. OS 캐시를 비우지 않았고 독립된 반복 실험도 아님.

### NetVLAD 조건의 시간

| 단계 | 시간 |
| --- | ---: |
| 검색 프로세스 전체 | 27.625초 |
| └ 라이브러리 가져오기 | 1.855초 |
| └ 모델 로딩·특징 추출·저장 | 24.656초 |
| └ 벡터 검색·쌍 저장 | 0.613초 |
| SIFT 매칭·기하 검증 | 0.659초 |
| COLMAP mapper | 11.121초 |
| 공통 SIFT 추출: 기존 측정값 재사용 | 12.735초 |
| **전체** | **52.140초** |

검색 프로세스 전체에는 Python 시작·종료 등 부가 시간도 있으므로 하위 세 항목의 합과 정확히 같지 않음. 하위 항목은 전체 시간에 다시 더하지 않음. 검색 프로세스가 보고한 PyTorch 최대 할당 GPU 메모리는 1,229,676,544바이트임. 드라이버·다른 프로세스·COLMAP까지 포함한 전체 최대 VRAM 수치는 아님.

### 검색한 쌍의 촬영 순서 분포

| 지표 | 결과 |
| --- | ---: |
| 방향을 구분한 상위 후보 | 2,475쌍 |
| 중복 제거한 쌍 | 1,473쌍 |
| 두 사진의 프레임 순서 차이 중앙값 | 2장 |
| 순서 차이가 10장 이하인 쌍 | 1,195쌍 (약 81.1%) |
| 순서 차이가 30장 초과인 쌍 | 201쌍 |

| 산출물 | 비공개 실험 자료 식별자 |
| --- | --- |
| 정상 완료 실행 | `netvlad-top5-3c7bcb01d4bd` |
| 설정·시간·등록 목록 | `results.json`, `retrieval-stages.json` |
| 검색 벡터·사진 쌍 | `global-feats-netvlad.h5`, `retrieved-pairs.txt`, `unique-pairs.txt` |
| 분포·비교표 | `pair-distance-summary.json`, `comparison.csv` |
| 실행 근거 | `netvlad.log`, `matching.log`, `mapper.log`, `database.db`, `sparse/` |

선택 실행 테스트 1건이 정상 종료했으며, 최종 DB 무결성 검사도 통과함.

## 해석·한계·다음 검증

- 전수 기준보다 약 39.0% 짧았으나 선택 모델 등록이 283장에서 33장으로 감소해 현재 설정으로 대체할 근거는 없음.
- 순서상 가까운 사진이 검색 후보의 대부분이었음. 시차·구간 연결에 필요한 쌍이 부족했을 가능성이 있으나, 이 분포만으로 카메라 등록 부족의 원인을 확정할 수 없음.
- 상위 후보 수 5는 참고 논문의 설정을 따른 값임. 더 많은 후보나 시간상 먼 후보를 추가하는 방식은 이번에 실행하지 않았음.
- 검색·매칭·mapper를 정상 실행한 것과 품질 기준을 통과한 것은 다름. 이번 결과는 기존 임시 등록 기준에 미달함.
- SIFT 특징점과 mapper를 유지해 검색 쌍 선택 효과를 비교함. 참고 논문의 hloc 기반 매칭 전체나 카메라 보정 오차를 재현한 실험으로 표현하지 않음.
- 현재 실험에서는 전수매칭을 기본으로 유지하는 방향이 타당함. 새로운 검색 방식 채택은 다른 영상과 반복 실행에서 등록 범위·전체 시간의 이점을 확인한 뒤 결정함.
