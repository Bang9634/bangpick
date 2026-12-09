# 시각 자료

각 그림은 [시스템 설계](../architecture.md)의 다른 질문에 답합니다.

| 그림 | 범위 | 편집 원본 | 웹용 | 보고서용 |
| --- | --- | --- | --- | --- |
| 전체 시스템 구성 | 서비스 설계의 구성 요소와 연결 | [PUML](system-overview.puml) | [SVG](system-overview.svg) | [PNG](system-overview.png) |
| 업로드부터 투어 공개까지 | 서비스 설계의 재구성·검수·공개 | [PUML](reconstruction-flow.puml) | [SVG](reconstruction-flow.svg) | [PNG](reconstruction-flow.png) |
| OCI 영상·PLY 전송 | 현재 개발 환경의 API 요청과 실제 파일 이동 | [PUML](oci-transfer-flow.puml) | [SVG](oci-transfer-flow.svg) | [PNG](oci-transfer-flow.png) |
| 매물과 투어 버전 | 서비스 설계의 매물·작업·투어 버전 테이블 관계(미구현) | [PUML](listing-domain.puml) | [SVG](listing-domain.svg) | [PNG](listing-domain.png) |
| 스토리지 의존성 경계 | 백엔드 코드의 인터페이스와 OCI 어댑터 | [PUML](storage-boundary.puml) | [SVG](storage-boundary.svg) | [PNG](storage-boundary.png) |

## 편집과 재생성

원본은 [PlantUML](https://plantuml.com/) 텍스트 파일(`*.puml`)입니다. PlantUML(Java 필요)과 Graphviz(클래스·구성도 배치에 사용)를 설치하고 저장소 루트에서 실행합니다.

```sh
sh docs/diagrams/render.sh                      # 모든 그림
sh docs/diagrams/render.sh oci-transfer-flow    # 지정한 그림만
```

`plantuml` 명령이 PATH에 없으면 `PLANTUML_JAR=/path/to/plantuml.jar sh docs/diagrams/render.sh`처럼 jar 경로를 지정합니다. 경로에 공백이 있으면 `PLANTUML_JAR="/path with space/plantuml.jar"`처럼 따옴표로 감쌉니다. Windows에서는 Git Bash에서 같은 방식으로 실행합니다. 스크립트는 렌더링 전에 Graphviz `dot`(PATH 또는 `GRAPHVIZ_DOT`)이 있는지 확인하고, 없으면 출력물을 덮어쓰지 않고 중단합니다.

**PUML이 원본**이며 수정할 때 SVG와 PNG를 함께 다시 생성합니다. PNG는 160 DPI로, 보고서에서 글꼴 모양을 유지할 때 사용합니다. 보고서에 인용할 때 그림의 범위와 저장소 커밋을 함께 기록합니다.

- 그림 종류에 맞는 PlantUML 다이어그램을 사용합니다. 요청·응답 순서는 시퀀스, 처리 흐름과 분기는 활동, 코드 구조는 클래스, 서비스 구성은 구성도(`rectangle`·`database` 등)로 그립니다.
- 파일 이름과 첫 줄의 `@startuml <이름>`을 같게 씁니다. PlantUML은 출력 파일 이름을 `@startuml` 이름에서 정하므로, 다르면 스크립트가 렌더링 전에 중단합니다.
- 기본으로 렌더링 환경의 기본 글꼴을 사용하며, `DIAGRAM_FONT="Apple SD Gothic Neo"`처럼 글꼴을 지정할 수 있습니다. 한국어 글꼴이 없는 환경(예: 최소 Linux 컨테이너)에서는 글자가 깨질 수 있습니다. 글꼴 차이로 출력물이 달라질 수 있으므로 원본을 바꾼 그림만 이름을 지정해 다시 생성하고 커밋합니다.
- PlantUML은 폐기 예정 문법을 오류 없이 그림 안에 경고 문구로 그립니다. 생성한 이미지를 열어 경고 문구가 없는지 확인합니다.
