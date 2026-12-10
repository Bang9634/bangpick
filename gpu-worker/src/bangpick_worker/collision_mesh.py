"""PLY에서 SplatTransform으로 충돌 메시를 생성하는 단계"""

import json
import math
from pathlib import Path
import shutil
import struct
import subprocess
from tempfile import TemporaryDirectory, TemporaryFile


class CollisionMeshError(Exception):
    """충돌 메시 생성 실패 사유와 오류 코드를 전달함."""

    def __init__(self, message: str, *, code: str = "COLLISION_MESH_FAILED") -> None:
        super().__init__(message)
        self.code = code


def resolve_collision_tools(splat_transform_script: Path, node_executable: str = "node") -> tuple[Path, str]:
    """SplatTransform 스크립트와 Node.js를 확인하고 실행 경로를 반환함."""
    script = splat_transform_script.resolve()

    if not script.is_file():
        raise CollisionMeshError("SplatTransform 실행 스크립트를 찾을 수 없습니다", code="SPLAT_TRANSFORM_NOT_FOUND")

    node = shutil.which(node_executable)
    if node is None:
        raise CollisionMeshError("Node.js 실행 파일을 찾을 수 없습니다", code="NODE_NOT_FOUND")

    return script, node


def _validate_collision_glb(path: Path) -> None:
    
    if not path.is_file():
        raise CollisionMeshError("충돌 GLB가 생성되지 않았습니다", code="COLLISION_GLB_NOT_FOUND")

    size = path.stat().st_size
    document = None
    binary_size = None
    with path.open("rb") as file:
        header = file.read(12)
        if len(header) != 12:
            raise CollisionMeshError("GLB 헤더가 잘렸습니다", code="INVALID_COLLISION_GLB")
        magic, version, declared_size = struct.unpack("<4sII", header)
        if magic != b"glTF" or version != 2 or declared_size != size:
            raise CollisionMeshError("GLB 형식·버전 또는 파일 크기가 올바르지 않습니다", code="INVALID_COLLISION_GLB")

        while file.tell() < size:
            chunk_header = file.read(8)
            if len(chunk_header) != 8:
                raise CollisionMeshError("GLB 청크 헤더가 잘렸습니다", code="INVALID_COLLISION_GLB")
            length, kind = struct.unpack("<II", chunk_header)
            if length % 4 or file.tell() + length > size:
                raise CollisionMeshError("GLB 청크 크기가 올바르지 않습니다", code="INVALID_COLLISION_GLB")

            if document is None:
                if kind != 0x4E4F534A or not 0 < length <= 16 * 1024 * 1024:
                    raise CollisionMeshError("GLB JSON 청크가 올바르지 않습니다", code="INVALID_COLLISION_GLB")
                try:
                    document = json.loads(file.read(length).decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    raise CollisionMeshError("GLB JSON을 읽을 수 없습니다", code="INVALID_COLLISION_GLB") from None
            else:
                if kind != 0x004E4942 or binary_size is not None:
                    raise CollisionMeshError("GLB 바이너리 청크가 올바르지 않습니다", code="INVALID_COLLISION_GLB")
                binary_size = length
                file.seek(length, 1)

    try:
        if document["asset"]["version"] != "2.0" or binary_size is None:
            raise ValueError
        buffers = document["buffers"]
        if len(buffers) != 1 or "uri" in buffers[0]:
            raise ValueError
        data_size = buffers[0]["byteLength"]
        if not isinstance(data_size, int) or not 0 < data_size <= binary_size <= data_size + 3:
            raise ValueError
        triangle_count = 0
        accessors = document["accessors"]
        for mesh in document["meshes"]:
            for primitive in mesh["primitives"]:
                if primitive.get("mode", 4) != 4:
                    raise ValueError
                position = accessors[primitive["attributes"]["POSITION"]]
                count = position["count"]
                if position["type"] != "VEC3" or position["componentType"] != 5126:
                    raise ValueError
                if not isinstance(count, int) or count <= 0:
                    raise ValueError
                if "indices" in primitive:
                    indices = accessors[primitive["indices"]]
                    if indices["type"] != "SCALAR" or indices["componentType"] not in (5121, 5123, 5125):
                        raise ValueError
                    count = indices["count"]
                if not isinstance(count, int) or count <= 0 or count % 3:
                    raise ValueError
                triangle_count += count // 3
        if triangle_count == 0:
            raise ValueError
    except (KeyError, IndexError, TypeError, ValueError):
        raise CollisionMeshError("GLB에 유효한 충돌용 삼각형 메시가 없습니다", code="INVALID_COLLISION_GLB") from None


def generate_collision_mesh(ply_path: Path, output_dir: Path, *, splat_transform_script: Path, node_executable: str = "node", voxel_size: float = 0.05, min_opacity: float = 0.2, timeout_seconds: float = 300) -> Path:    
    
    if (
        not math.isfinite(voxel_size) or voxel_size <= 0
        or not math.isfinite(min_opacity) or not 0 <= min_opacity < 1
        or not math.isfinite(timeout_seconds) or timeout_seconds <= 0
    ):
        raise CollisionMeshError("복셀 크기와 제한 시간은 양수, 불투명도 기준은 0 이상 1 미만이어야 합니다", code="INVALID_COLLISION_SETTINGS")

    ply_path = ply_path.resolve()
    output_dir = output_dir.resolve()
    splat_transform_script, node = resolve_collision_tools(splat_transform_script, node_executable)

    if not ply_path.is_file():
        raise CollisionMeshError("입력 PLY가 없습니다", code="COLLISION_PLY_NOT_FOUND")
    with ply_path.open("rb") as file:
        if file.readline().strip() != b"ply":
            raise CollisionMeshError("입력 파일이 PLY 형식이 아닙니다", code="INVALID_COLLISION_PLY")
    if output_dir.exists():
        raise CollisionMeshError("충돌 출력 폴더가 이미 존재합니다", code="COLLISION_OUTPUT_EXISTS")

    output_dir.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".collision-", dir=output_dir.parent) as temporary:
        work_dir = Path(temporary)
        command = [
            node, str(splat_transform_script), str(ply_path),
            "-V", f"opacity,gt,{min_opacity}",
            "--voxel-size", str(voxel_size),
            "--collision-mesh", "smooth",
            str(work_dir / "room.voxel.json"),
        ]

        with TemporaryFile() as log:
            try:
                subprocess.run(
                    command, check=True, stdin=subprocess.DEVNULL,
                    stdout=log, stderr=subprocess.STDOUT, timeout=timeout_seconds,
                )
            except FileNotFoundError:
                raise CollisionMeshError("Node.js를 실행할 수 없습니다", code="NODE_NOT_FOUND") from None
            except subprocess.TimeoutExpired:
                raise CollisionMeshError(
                    f"충돌 메시 생성 시간 초과 (제한 {timeout_seconds:g}초)",
                    code="COLLISION_MESH_TIMEOUT",
                ) from None
            except subprocess.CalledProcessError as error:
                log.seek(max(0, log.tell() - 8192))
                detail = "\n".join(log.read().decode("utf-8", errors="replace").splitlines()[-15:])
                raise CollisionMeshError(
                    f"충돌 메시 생성 실패 (종료 코드 {error.returncode})\n{detail}",
                    code="COLLISION_MESH_COMMAND_FAILED",
                ) from None

        generated = work_dir / "room.collision.glb"
        _validate_collision_glb(generated)
        result_dir = work_dir / "result"
        result_dir.mkdir()
        generated.rename(result_dir / "room.collision.glb")
        result_dir.rename(output_dir)

    return output_dir / "room.collision.glb"
