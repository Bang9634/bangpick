"""Registration coverage on the FFmpeg output timeline."""

from itertools import groupby
import struct


def registered_names(path):
    names = set()
    size = path.stat().st_size
    with path.open("rb") as file:
        count, = struct.unpack("<Q", file.read(8))
        if count > size // 73:
            raise ValueError("Invalid COLMAP image count")
        for _ in range(count):
            if len(file.read(64)) != 64:  # image ID, quaternion, translation, camera ID
                raise ValueError("Truncated COLMAP image")
            name = bytearray()
            while (character := file.read(1)) != b"\0":
                if not character or len(name) >= 65536:
                    raise ValueError("Invalid COLMAP image name")
                name += character
            names.add(name.decode("utf-8"))
            points, = struct.unpack("<Q", file.read(8))
            if file.tell() + points * 24 > size:
                raise ValueError("Truncated COLMAP observations")
            file.seek(points * 24, 1)
    if len(names) != count:
        raise ValueError("Duplicate COLMAP image name")
    return names


def registration_coverage(image_names, model_file, fps):
    registered = registered_names(model_file) if model_file else set()
    if registered - set(image_names):
        raise ValueError("Unknown registered image")
    gaps = []
    for found, entries in groupby(enumerate(image_names), key=lambda row: row[1] in registered):
        if not found:
            gap = list(entries)
            start, first = gap[0]
            end, last = gap[-1]
            gaps.append({
                "first_image": first, "last_image": last, "frames": len(gap),
                "start_seconds": start / fps, "end_seconds_exclusive": (end + 1) / fps,
                "duration_seconds": len(gap) / fps,
            })
    return {
        "timeline": "FFmpeg output frame grid, relative to the first extracted frame",
        "fps": fps,
        "registered": [name for name in image_names if name in registered],
        "unregistered": [name for name in image_names if name not in registered],
        "registered_ratio": len(registered) / len(image_names),
        "gaps": gaps,
        "longest_gap": max(gaps, key=lambda gap: gap["frames"], default=None),
    }
