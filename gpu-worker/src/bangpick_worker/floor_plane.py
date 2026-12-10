"""PLY에서 바닥 평면을 추정함."""

from pathlib import Path
from time import perf_counter

import numpy as np


def _unit_vector(value):
    vector = np.asarray(value, dtype=np.float64)

    if vector.shape != (3,) or not np.isfinite(vector).all():
        raise ValueError("방향 벡터가 유효하지 않습니다")

    length = float(np.linalg.norm(vector))
    if not np.isfinite(length) or length <= 1e-12:
        raise ValueError("방향 벡터의 길이가 유효하지 않습니다")

    return vector / length


def _estimate_floor(
    ply_path: Path,
    up,
    camera_positions,
    *,
    max_points: int,
    iterations: int,
    min_inliers: int,
    min_inlier_ratio: float,
    max_tilt_degrees: float,
):
    from plyfile import PlyData

    up = _unit_vector(up)

    vertices = PlyData.read(ply_path)["vertex"].data
    points = np.column_stack([
        vertices["x"],
        vertices["y"],
        vertices["z"],
    ]).astype(np.float64)

    opacity = np.asarray(vertices["opacity"], dtype=np.float64)
    opacity_threshold = np.log(0.2 / 0.8)
    valid = (
        np.isfinite(points).all(axis=1)
        & np.isfinite(opacity)
        & (opacity > opacity_threshold)
    )
    points = points[valid]

    if len(points) < min_inliers:
        return None

    # 극단적으로 멀리 떨어진 점을 추정 입력에서 제외함.
    lower, upper = np.quantile(
        points,
        [0.005, 0.995],
        axis=0,
    )
    inside = (
        (points >= lower).all(axis=1)
        & (points <= upper).all(axis=1)
    )
    points = points[inside]

    if len(points) < min_inliers:
        return None

    extent = float(np.linalg.norm(upper - lower))
    if not np.isfinite(extent) or extent <= 1e-12:
        return None

    # 장면 크기에 비례한 거리 기준을 사용
    distance_threshold = extent * 0.004
    voxel_size = distance_threshold * 2

    heights = points @ up
    points = points[
        heights <= np.quantile(heights, 0.35)
    ]

    if len(points) < min_inliers:
        return None

    # 고립된 점의 영향을 줄임. 원본 PLY에는 반영하지 않음
    cells = np.floor(
        (points - lower) / voxel_size
    ).astype(np.int64)

    _, inverse, counts = np.unique(
        cells,
        axis=0,
        return_inverse=True,
        return_counts=True,
    )
    points = points[counts[inverse] >= 3]

    if len(points) < min_inliers:
        return None

    rng = np.random.default_rng(87)

    if len(points) > max_points:
        selected = rng.choice(
            len(points),
            size=max_points,
            replace=False,
        )
        points = points[selected]

    cameras = None
    if camera_positions is not None:
        cameras = np.asarray(
            camera_positions,
            dtype=np.float64,
        )

        if (
            cameras.ndim != 2
            or cameras.shape[1] != 3
            or not np.isfinite(cameras).all()
        ):
            raise ValueError("카메라 위치가 유효하지 않습니다")

        if len(cameras) == 0:
            cameras = None

    minimum = max(
        min_inliers,
        int(np.ceil(len(points) * min_inlier_ratio)),
    )
    min_up_dot = np.cos(np.radians(max_tilt_degrees))
    reference = np.median(points, axis=0)

    def acceptable(normal, height):
        if float(np.dot(normal, up)) < min_up_dot:
            return False

        if cameras is not None:
            # 바닥 후보가 대부분의 촬영 카메라보다 아래에 있어야 함.
            above = (
                np.einsum("ij,j->i", cameras, normal)
                - height
                > distance_threshold
            )
            if float(np.mean(above)) < 0.9:
                return False

        return True

    best = None

    for _ in range(iterations):
        a, b, c = points[
            rng.choice(len(points), size=3, replace=False)
        ]

        normal = np.cross(b - a, c - a)
        length = float(np.linalg.norm(normal))
        if length <= 1e-12:
            continue

        normal /= length
        if np.dot(normal, up) < 0:
            normal = -normal

        height = float(np.dot(normal, a))
        if not acceptable(normal, height):
            continue

        distances = np.abs(
            np.einsum("ij,j->i", points, normal) - height
        )
        inliers = distances <= distance_threshold
        count = int(inliers.sum())

        if count < minimum:
            continue

        # 같은 수평 기준점에서 비교해 충분히 지지되는 낮은 평면을 선택함.
        level = (
            height - float(np.dot(normal, reference))
        ) / float(np.dot(normal, up))

        if (
            best is None
            or level < best["level"] - distance_threshold * 2
            or (
                abs(level - best["level"]) <= distance_threshold * 2
                and count > best["count"]
            )
        ):
            best = {
                "level": level,
                "count": count,
                "inliers": inliers,
            }

    if best is None:
        return None

    inliers = best["inliers"]

    # RANSAC 인라이어를 사용해 평면을 다시 맞춤.
    for _ in range(2):
        supported = points[inliers]
        center = supported.mean(axis=0)

        _, singular_values, axes = np.linalg.svd(
            supported - center,
            full_matrices=False,
        )

        # 선이나 한 점에 가까운 자료는 평면으로 인정하지 않음.
        if singular_values[1] <= extent * 1e-8:
            return None

        normal = _unit_vector(axes[-1])
        if np.dot(normal, up) < 0:
            normal = -normal

        height = float(np.dot(normal, center))
        if not acceptable(normal, height):
            return None

        distances = np.abs(
            np.einsum("ij,j->i", points, normal) - height
        )
        inliers = distances <= distance_threshold

        if int(inliers.sum()) < minimum:
            return None

    return {
        "normal": normal.tolist(),
        "height": height,
        "inlierRatio": float(np.mean(inliers)),
        "method": "ransac_svd",
    }


def estimate_floor(
    ply_path: Path,
    up,
    camera_positions=None,
    *,
    max_points: int = 20_000,
    iterations: int = 400,
    min_inliers: int = 200,
    min_inlier_ratio: float = 0.15,
    max_tilt_degrees: float = 30,
):
    """바닥 평면을 반환함. 지지점이 부족하면 None을 반환함."""
    if (
        max_points < 3
        or iterations < 1
        or not 3 <= min_inliers <= max_points
        or not 0 < min_inlier_ratio <= 1
        or not 0 <= max_tilt_degrees < 90
    ):
        raise ValueError("바닥 추정 설정이 유효하지 않습니다")

    started = perf_counter()

    try:
        return _estimate_floor(
            Path(ply_path),
            up,
            camera_positions,
            max_points=max_points,
            iterations=iterations,
            min_inliers=min_inliers,
            min_inlier_ratio=min_inlier_ratio,
            max_tilt_degrees=max_tilt_degrees,
        )
    finally:
        elapsed = perf_counter() - started
        print(f"Floor estimation: {elapsed:.3f}s")