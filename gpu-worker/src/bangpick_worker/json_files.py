"""원자적 JSON 저장. 메타데이터 전용 Python(3.10)에서도 불러오므로 표준 라이브러리만 사용함."""

import json
from pathlib import Path
from tempfile import NamedTemporaryFile


def write_json(path, value):
    with NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False) as file:
        staged = Path(file.name)
        try:
            json.dump(value, file, ensure_ascii=False, indent=2, allow_nan=False)
            file.write("\n")
            file.close()
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)
