#!/bin/sh
set -eu

# 사용법: sh docs/diagrams/render.sh [그림 이름 ...]
# 인자가 없으면 모든 *.puml을, 있으면 지정한 그림만 다시 생성한다.
# 예: sh docs/diagrams/render.sh oci-transfer-flow storage-boundary.puml

# PlantUML은 기본으로 PATH의 plantuml을 쓴다. jar로 실행할 때는
# PLANTUML_JAR=/path/to/plantuml.jar로 지정한다. 경로에 공백이 있어도 된다.
run_plantuml() {
  if [ -n "${PLANTUML_JAR:-}" ]; then
    # headless가 아니면 macOS에서 PNG 생성 중 Java가 화면 창을 기다리며 멈출 수 있다.
    java -Djava.awt.headless=true -jar "$PLANTUML_JAR" "$@"
  else
    plantuml "$@"
  fi
}

# DIAGRAM_FONT를 지정하면 그 글꼴로 그린다. 지정하지 않으면 렌더링 환경의 기본 글꼴을 쓴다.
render() {
  if [ -n "${DIAGRAM_FONT:-}" ]; then
    run_plantuml "-SdefaultFontName=$DIAGRAM_FONT" "$@"
  else
    run_plantuml "$@"
  fi
}

if ! run_plantuml -version >/dev/null 2>&1; then
  echo 'PlantUML이 필요합니다. PATH에 plantuml이 없으면 PLANTUML_JAR로 jar 경로를 지정합니다.' >&2
  exit 1
fi

# 클래스·구성도 배치에 Graphviz가 필요하다. 없으면 PlantUML이 오류를 그림으로
# 그려 기존 출력물을 덮어쓸 수 있으므로 렌더링 전에 중단한다.
# PlantUML과 같이 GRAPHVIZ_DOT이 지정되어 있으면 그 경로를 확인한다.
if [ -n "${GRAPHVIZ_DOT:-}" ]; then
  if [ ! -x "$GRAPHVIZ_DOT" ]; then
    echo "GRAPHVIZ_DOT에 지정한 dot을 실행할 수 없습니다: $GRAPHVIZ_DOT" >&2
    exit 1
  fi
elif ! command -v dot >/dev/null 2>&1; then
  echo 'Graphviz의 dot이 필요합니다.' >&2
  exit 1
fi

diagram_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)

if [ $# -eq 0 ]; then
  set -- "$diagram_dir"/*.puml
else
  for diagram_arg do
    shift
    set -- "$@" "$diagram_dir/$(basename -- "$diagram_arg" .puml).puml"
  done
fi

# PlantUML은 출력 파일 이름을 원본 파일 이름이 아니라 `@startuml <이름>`에서 정한다.
# 두 이름이 다르면 문서 링크가 가리키는 파일이 갱신되지 않으므로 렌더링 전에 확인한다.
for diagram_source do
  if [ ! -f "$diagram_source" ]; then
    echo "그림 원본이 없습니다: $diagram_source" >&2
    exit 1
  fi
  diagram_name=$(basename -- "$diagram_source" .puml)
  declared_name=$(sed -n '1s/^@startuml[[:space:]]*//p' "$diagram_source" | tr -d '\r')
  if [ "$declared_name" != "$diagram_name" ]; then
    echo "$diagram_name.puml의 첫 줄은 '@startuml $diagram_name'이어야 합니다." >&2
    exit 1
  fi
done

# 문법 오류가 있으면 PlantUML이 0이 아닌 코드로 종료해 스크립트가 중단된다.
render -tsvg "$@"
render -tpng -Sdpi=160 "$@"
