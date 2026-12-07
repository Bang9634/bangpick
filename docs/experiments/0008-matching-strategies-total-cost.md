# 0008 — 순차·전수·Vocabulary Tree 결합 매칭의 전체 비용 비교

- 날짜: 2026-12-03
- 작성자: skdks2525
- 상태: 완료 (조건별 유효 결과 1회)
- 증거: 로컬 도구 직접 실행. 동일 입력의 해시 목록·특징점 DB·명령 로그·희소 모델·검증 요약으로 확인함.

## 목적과 판정 기준

[실험 0005](0005-colmap-sequential-pairing.md)에서 일부 실행이 겹쳐 처리 시간의 직접 비교에 한계가 있었음. 동일한 JPG와 SIFT 특징점 DB를 사용해 순차매칭, 전수매칭, 순차매칭에 Vocabulary Tree 검색을 추가한 두 조건을 비교함.

검색으로 매칭할 쌍이 줄어들더라도 트리 로딩·색인·검색 비용을 포함했을 때 유리한지 확인함. 등록 수뿐 아니라 선택 모델의 연속 미등록 구간과 전체 처리 시간을 함께 평가함. 3DGS 학습·OCI·큐·웹 성능·실측 정확성은 범위에 포함하지 않음.

## 입력과 재현 환경

| 항목 | 조건 |
| --- | --- |
| 입력 | [실험 0007](0007-hdr-tonemapping-colmap.md)의 톤매핑 미적용 JPG 495장, 6 FPS, 1080×1920 |
| 동일성 확인 | `input-images.json`에 프레임별 이름·SHA-256 기록. 재실행도 같은 목록과 대조 |
| 환경 | Windows, RTX 3070 Ti 8GB, Python 3.10.0, COLMAP 3.11.1 CUDA 빌드 |
| 공통 특징점 | `feature_extractor --ImageReader.single_camera 1`로 1회 생성한 매칭 전 DB를 각 조건에 복사 |
| 공통 매칭 | GPU 인덱스 0, `--SiftMatching.max_num_matches 12000` |
| 카메라 추정 | COLMAP `mapper` 기본 설정 |
| Vocabulary Tree | `vocab_tree_flickr100K_words32K.bin`, 15,229,678바이트 |
| 트리 SHA-256 | `d37d8f19ee0a49705c4c0b06967a08cedfed5cf86519eada3271497256732bc2` |
| 코드 기준 | 저장소 `318a760` 위 로컬 `tests/test_matching_strategies.py`. 실험 변경분은 미커밋 상태 |

## 실행 방법

### 네 조건

| 조건 | 실행 명령 | 추가 설정 |
| --- | --- | --- |
| 전수 | `exhaustive_matcher` | 모든 사진 쌍 비교 |
| 순차 | `sequential_matcher` | `overlap=10`, `quadratic_overlap=1`, `loop_detection=0` |
| 순차+3장마다 검색 | `sequential_matcher` | 같은 순차 설정, `loop_detection=1`, `loop_detection_period=3`, 후보 50장, 트리 경로 지정 |
| 순차+매 장 검색 | `sequential_matcher` | 같은 순차 설정, `loop_detection=1`, `loop_detection_period=1`, 후보 50장, 트리 경로 지정 |

3.11.1의 `quadratic_overlap=1`은 시간상 1·2·4·8장 뒤처럼 간격을 늘린 사진을 고름. `overlap=10`을 바로 뒤의 10장 모두와 비교한다는 뜻으로 해석하지 않음. [버전 고정 구현](https://github.com/colmap/colmap/blob/3.11.1/src/colmap/feature/pairing.cc)

1. 매칭 결과가 없는 공통 DB와 JPG 해시 목록을 준비함.
2. 조건마다 DB를 새로 복사하고 매칭을 수행함. 조건들을 동시에 실행하지 않음.
3. DB 무결성을 확인하고 기본 `mapper`를 실행함.
4. 가장 큰 단일 모델의 등록 사진과 최장 연속 미등록 구간을 읽음. 구간에는 입력의 시작·끝도 포함함.
5. `two_view_geometries` 전체 행을 비교 쌍, `rows > 0`인 행을 검증된 쌍으로 집계함.

`gpu-worker/`에서 Worker 모듈과 COLMAP 경로를 준비하고 다음 환경변수를 설정함.

| 환경변수 | 값 |
| --- | --- |
| `BANGPICK_RUN_MATCHING_STRATEGY_TEST` | `1` |
| `BANGPICK_TEST_IMAGES` | 톤매핑 미적용 JPG 폴더 |
| `BANGPICK_VOCAB_TREE` | 위 Vocabulary Tree 파일 |
| `BANGPICK_TEST_WORK_DIR` | 비공개 실험 결과 폴더 |

```bash
python -m unittest discover -s tests -p test_matching_strategies.py -v
```

`BANGPICK_SHARED_FEATURE_RUN`은 기존 공통 DB·입력 해시·추출 시간을 재사용할 때 지정함. `BANGPICK_MATCHING_STRATEGIES`는 특정 조건만 다시 확인할 때 사용하는 선택 변수임. 실제 최종 비교값은 최초 전수·순차 결과와, 같은 특징점 DB로 다시 실행한 검색 두 조건을 합친 것임.

매칭 시간은 명령 시작부터 종료까지 측정하며 트리 로딩·색인·검색·추가 특징점 매칭·기하 검증을 포함함. 전체 시간은 **공통 특징점 추출 12.735초 + 매칭 + mapper**임. 이미지 추출·DB 복사·결과 분석은 제외함. OS 캐시를 강제로 비우지는 않았음.

## 결과

| 조건 | 비교 쌍 | 검증된 쌍 | 선택 모델 등록 | 최장 연속 미등록 | 매칭 | mapper | 전체 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 전수 | 122,265 | 4,024 | **283장 (57.2%)** | **68장** | 21.620초 | 51.135초 | **85.490초** |
| 순차 | 3,944 | 1,218 | 20장 (4.0%) | 240장 | 2.411초 | 9.976초 | 25.122초 |
| 순차+3장마다 검색 | 10,314 | 2,384 | 227장 (45.9%) | 71장 | 33.545초 | 49.261초 | 95.541초 |
| 순차+매 장 검색 | 19,981 | 3,637 | 279장 (56.4%) | 71장 | 39.561초 | 52.310초 | 104.606초 |

순차 결과는 등록 2장·20장의 두 모델로 나뉨. 다른 최종 조건은 각각 한 모델을 생성함. 여러 모델의 등록 수를 합쳐 단일 모델의 등록 수로 표시하지 않음.

| 산출물 | 비공개 실험 자료 식별자 |
| --- | --- |
| 공통 특징점·전수·순차 | `matching-strategies-bb5d78f6375d` |
| 검색 두 조건의 최종 결과 | `matching-strategies-a64c066717f3` |
| 최종 비교 근거 | `validated-summary.json`, `validated-summary.csv` |
| 조건별 원본 | `results.json`, `matching.log`, `mapper.log`, `database.db`, `sparse/` |

최초 검색 조건에 DB 오류가 있어 해당 결과는 제외하고 동일 설정·새 DB로 재실행함. 표의 네 결과는 모두 정상 완료와 무결성 검사를 통과한 값임. 실패 실행은 반복 성능 측정에 포함하지 않으며 원본 로그를 보존함.

## 해석·한계·다음 검증

- 이 입력에서는 전수매칭이 등록 수·미등록 구간에서 가장 좋았고, 검색을 결합한 두 조건보다 빨랐음.
- 매 장 검색은 전수에 가까운 등록 수를 얻었지만 전체 시간이 약 19.1초 길었음. 검색으로 비교 쌍이 줄어도 검색 자체의 비용이 생김.
- 순차의 짧은 실행 시간은 충분한 재구성을 완료한 처리 시간과 같은 의미가 아님. 등록 부족과 넓은 미등록 구간을 함께 봐야 함.
- 검색 조건별 유효 결과 1회이므로 통계적인 우열이나 다른 영상에 대한 일반화는 하지 않음. OS 캐시·실행 순서 영향과 mapper 결과 변동을 통제한 반복 실험은 아님.
- 현재 데이터의 기본 매칭을 전수로 선택할 실험 근거로 사용함. 서비스 기본값 변경과 팀 공통 기술 결정은 별도 코드·리뷰에서 확인해야 함.
- 기준 미달 후의 복구 정책은 [이슈 #19](https://github.com/Bang9634/bangpick/issues/19)에서 다룸. 자동 톤매핑이나 다른 매칭 방식의 효과가 입증됐다고 해석하지 않음.
