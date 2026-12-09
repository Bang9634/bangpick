"""고정 6fps와 주변 선명 프레임 선택을 비교하는 선택 실행 실험.

iVS3D의 Laplacian 분산 계산과 주변 프레임 교체 아이디어를 참고함.
전체 iVS3D 플러그인을 재현한 구현은 아니며, 탐색 구간은 이 실험의 설정임.
원본·JPG·DB·비교 이미지는 환경변수로 지정한 저장소 밖 폴더에 보관함.
"""

import csv
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import time
import unittest

from test_matching_strategies import read_model_metrics


def choose_nearby_frames(frames, baseline):
    """기준 프레임 사이의 중간 시각으로 구간을 나누고 구간마다 한 장을 선택함."""
    selected = []
    cursor = 0
    for index, reference in enumerate(baseline):
        boundary = ((reference["time"] + baseline[index + 1]["time"]) / 2
                    if index + 1 < len(baseline) else float("inf"))
        candidates = []
        while cursor < len(frames) and frames[cursor]["time"] < boundary:
            candidates.append(frames[cursor])
            cursor += 1
        if not candidates or reference["index"] not in {row["index"] for row in candidates}:
            raise ValueError("기준 프레임이 후보 구간에 포함되지 않습니다")
        selected.append(max(candidates, key=lambda row: (
            row["sharpness"], -abs(row["time"] - reference["time"]))))
    return selected


def frame_selection_expression(indices):
    """긴 합을 균형 있게 묶어 FFmpeg 수식 해석기의 재귀 깊이를 제한함."""
    expressions = [f"eq(n,{index})" for index in indices]
    if not expressions:
        raise ValueError("선택할 프레임이 없습니다")
    while len(expressions) > 1:
        expressions = ["(" + "+".join(expressions[index:index + 2]) + ")"
                       for index in range(0, len(expressions), 2)]
    return "select='" + expressions[0] + "'"


class FrameSelectionTests(unittest.TestCase):
    def test_selection_keeps_count_order_and_boundary_frames(self):
        frames = [{"index": i, "time": i / 30, "sharpness": value}
                  for i, value in enumerate([1, 2, 3, 9, 4, 2, 1, 4, 8, 2])]
        selected = choose_nearby_frames(frames, [frames[2], frames[7]])
        self.assertEqual([row["index"] for row in selected], [3, 8])
        self.assertEqual(len(selected), 2)

    def test_selection_expression_rejects_empty_input(self):
        with self.assertRaises(ValueError):
            frame_selection_expression([])


@unittest.skipUnless(os.getenv("BANGPICK_RUN_ADAPTIVE_PREPROCESS_TEST") == "1",
                     "대표 영상의 프레임 선택·COLMAP 비교를 요청한 경우에만 실행합니다")
class AdaptivePreprocessingExperimentTests(unittest.TestCase):
    def test_compare_fixed_fps_and_nearby_sharp_frames(self):
        import cv2
        import numpy as np
        from PIL import Image, ImageDraw, ImageOps

        video = Path(os.environ["BANGPICK_TEST_VIDEO"]).resolve()
        output = Path(os.environ["BANGPICK_TEST_WORK_DIR"]).resolve()
        ffmpeg = os.environ["BANGPICK_TEST_FFMPEG"]
        colmap = os.environ["BANGPICK_TEST_COLMAP"]
        self.assertTrue(video.is_file())
        resume = os.getenv("BANGPICK_ADAPTIVE_RESUME") == "1"
        previous = json.loads((output / "results.json").read_text(encoding="utf-8")) if resume else {}
        output.mkdir(parents=True, exist_ok=resume)
        report = {
            "source_sha256": hashlib.sha256(video.read_bytes()).hexdigest(),
            "fps": 6, "score_resolution": [360, 640],
            "sharpness": "8-bit gray Laplacian variance; CV_64F, ksize=1",
            "selection": "one maximum per nearest-baseline-time bin; ties choose nearest time",
            "reference": "https://github.com/iVS3D/iVS3D/blob/master/iVS3D/src/iVS3D-blurPlugin/blurlaplacian.cpp",
            "scope": "1 run per condition; exhaustive COLMAP; no 3DGS training",
            "cache_policy": "baseline first; OS/GPU caches not flushed",
            "runs": [row for row in previous.get("runs", []) if row["state"] == "complete"],
            "commands": previous.get("commands", []),
            "resumed_completed_conditions": [row["condition"] for row in previous.get("runs", [])
                                             if row["state"] == "complete"],
        }
        if resume:
            self.assertEqual(previous["source_sha256"], report["source_sha256"])
        previous_selection = (output / "selection.csv").read_bytes() if resume else None

        def save():
            temporary = output / "results.json.tmp"
            temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            temporary.replace(output / "results.json")

        def execute(command, logfile):
            print(f"Running {logfile.name}", flush=True)
            report["commands"].append(command)
            save()
            started = time.perf_counter()
            with logfile.open("wb") as log:
                subprocess.run(command, stdin=subprocess.DEVNULL, stdout=log,
                               stderr=subprocess.STDOUT, check=True, timeout=1800)
            return time.perf_counter() - started

        # 같은 디코더에서 모든 원본 프레임과 fps=6이 고른 프레임의 체크섬을 기록함.
        # 프레임 번호를 FPS로 단순 환산하지 않고 실제 선택 결과·PTS를 대조함.
        scan_log = output / "frame-scan.log"
        graph = ("[0:V:0]scale=360:640,format=gray,showinfo@original,split=2[all][sample];"
                 "[sample]fps=6,showinfo@sampled[picked]")
        command = [ffmpeg, "-hide_banner", "-nostdin", "-i", str(video),
                   "-filter_complex", graph, "-map", "[all]", "-fps_mode", "passthrough",
                   "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1",
                   "-map", "[picked]", "-f", "null", "-"]
        report["commands"].append(command)
        started = time.perf_counter()
        scores = []
        with scan_log.open("wb") as log:
            process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=log)
            try:
                while True:
                    raw = process.stdout.read(360 * 640)
                    if not raw:
                        break
                    self.assertEqual(len(raw), 360 * 640)
                    gray = np.frombuffer(raw, dtype=np.uint8).reshape(640, 360)
                    scores.append(float(cv2.Laplacian(gray, cv2.CV_64F, ksize=1).var()))
                self.assertEqual(process.wait(timeout=60), 0)
            finally:
                process.stdout.close()
                if process.poll() is None:
                    process.kill()
                    process.wait()
        report["scan_and_score_seconds"] = time.perf_counter() - started
        original, sampled = [], []
        expression = re.compile(r"n:\s*(\d+).*?pts_time:([\d.eE+-]+).*?checksum:([0-9A-F]+)")
        for line in scan_log.read_text(encoding="utf-8", errors="replace").splitlines():
            match = expression.search(line)
            if match:
                row = {"index": int(match[1]), "time": float(match[2]), "checksum": match[3]}
                (original if "showinfo@original" in line else sampled).append(row)
        self.assertEqual(len(original), len(scores))
        self.assertGreater(len(sampled), 1)
        for row, score in zip(original, scores):
            row["sharpness"] = score
        by_checksum = {}
        for row in original:
            by_checksum.setdefault(row["checksum"], []).append(row)
        baseline = [min(by_checksum[row["checksum"]], key=lambda item: abs(item["time"] - row["time"]))
                    for row in sampled]
        self.assertEqual(len({row["index"] for row in baseline}), len(baseline))
        adaptive = choose_nearby_frames(original, baseline)
        self.assertEqual(len({row["index"] for row in adaptive}), len(baseline))
        self.assertEqual(sorted(row["index"] for row in adaptive), [row["index"] for row in adaptive])
        report.update(source_frames=len(original), selected_frames=len(baseline),
                      replaced_frames=sum(a["index"] != b["index"] for a, b in zip(baseline, adaptive)),
                      mean_baseline_sharpness=float(np.mean([row["sharpness"] for row in baseline])),
                      mean_adaptive_sharpness=float(np.mean([row["sharpness"] for row in adaptive])))
        with (output / "selection.csv").open("w", newline="", encoding="utf-8") as file:
            writer = csv.writer(file)
            writer.writerow(["image", "baseline_frame", "baseline_pts", "baseline_score",
                             "adaptive_frame", "adaptive_pts", "adaptive_score"])
            for index, (a, b) in enumerate(zip(baseline, adaptive), 1):
                writer.writerow([f"frame_{index:06d}.jpg", a["index"], a["time"], a["sharpness"],
                                 b["index"], b["time"], b["sharpness"]])
        if resume:
            self.assertEqual(previous_selection, (output / "selection.csv").read_bytes())
        save()

        for label, selected in [("fixed_6fps", baseline), ("nearby_sharp", adaptive)]:
            if any(row["condition"] == label and row["state"] == "complete" for row in report["runs"]):
                print(f"Reusing completed condition: {label}", flush=True)
                continue
            directory = output / label
            images = directory / "images"
            sparse = directory / "sparse"
            images.mkdir(parents=True, exist_ok=resume)
            sparse.mkdir(exist_ok=resume)
            self.assertFalse(any(images.iterdir()), "미완료 조건의 JPG가 남아 있습니다. 새 실험 폴더를 사용하세요")
            row = {"condition": label, "images": len(selected), "state": "running"}
            report["runs"].append(row)
            # 두 조건의 디코더·JPG 설정을 맞추고 HDR 톤 매핑은 추가하지 않음.
            filter_path = directory / "selection-filter.txt"
            filter_path.write_text("fps=6" if label == "fixed_6fps" else
                                   frame_selection_expression([item["index"] for item in selected]),
                                   encoding="ascii")
            row["extraction_seconds"] = execute(
                [ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror",
                 "-i", str(video), "-map", "0:V:0", "-vf", filter_path.read_text(encoding="ascii"),
                 "-fps_mode", "vfr", "-q:v", "2", str(images / "frame_%06d.jpg")],
                directory / "extraction.log")
            names = sorted(path.name for path in images.glob("*.jpg"))
            self.assertEqual(len(names), len(selected))
            row["preprocessing_seconds"] = row["extraction_seconds"] + (
                report["scan_and_score_seconds"] if label == "nearby_sharp" else 0)
            database = directory / "database.db"
            row["features_seconds"] = execute(
                [colmap, "feature_extractor", "--database_path", str(database),
                 "--image_path", str(images), "--ImageReader.single_camera", "1"],
                directory / "feature_extractor.log")
            row["matching_seconds"] = execute(
                [colmap, "exhaustive_matcher", "--database_path", str(database),
                 "--SiftMatching.max_num_matches", "12000", "--SiftMatching.gpu_index", "0"],
                directory / "matching.log")
            row["mapper_seconds"] = execute(
                [colmap, "mapper", "--database_path", str(database),
                 "--image_path", str(images), "--output_path", str(sparse)], directory / "mapper.log")
            models = {path.name: read_model_metrics(path, names)
                      for path in sorted(sparse.iterdir()) if (path / "images.bin").is_file()}
            best = max(models, key=lambda name: models[name]["registered"]) if models else None
            row.update(models=models, selected_model=best, model_count=len(models))
            row.update(models[best] if best else {"registered": 0, "longest_unregistered_frames": len(names)})
            row["registered_percent"] = row["registered"] * 100 / len(names)
            with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as db:
                self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                row["features"] = db.execute("SELECT SUM(rows) FROM keypoints").fetchone()[0]
                row["verified_pairs"] = db.execute("SELECT COUNT(*) FROM two_view_geometries WHERE rows>0").fetchone()[0]
            row["total_seconds"] = sum(row[key] for key in (
                "preprocessing_seconds", "features_seconds", "matching_seconds", "mapper_seconds"))
            row["state"] = "complete"
            save()
            print(json.dumps({key: value for key, value in row.items()
                              if key not in {"models", "registered_names"}}, ensure_ascii=False), flush=True)

        # 시간대별로 고르게 고른 비교 시트와 점수 개선이 큰 사례를 별도로 남김.
        for label, indices in [
            ("timeline", np.linspace(0, len(baseline) - 1, 10, dtype=int).tolist()),
            ("largest_score_gain", sorted(range(len(baseline)), key=lambda i:
                adaptive[i]["sharpness"] - baseline[i]["sharpness"], reverse=True)[:10]),
        ]:
            sheet = Image.new("RGB", (720, 10 * 230), "white")
            draw = ImageDraw.Draw(sheet)
            for number, index in enumerate(indices):
                for column, condition in enumerate(["fixed_6fps", "nearby_sharp"]):
                    with Image.open(output / condition / "images" / f"frame_{index + 1:06d}.jpg") as img:
                        thumb = ImageOps.contain(img, (350, 198))
                        sheet.paste(thumb, (column * 360 + (350 - thumb.width) // 2, number * 230 + 27))
                    frame = baseline[index] if column == 0 else adaptive[index]
                    draw.text((column * 360 + 5, number * 230 + 5),
                              f"{condition}: {frame['time']:.3f}s / score {frame['sharpness']:.1f}", fill="black")
            sheet.save(output / f"comparison-{label}.jpg", quality=92)
        report["state"] = "complete"
        save()
        print(f"Experiment results: {output}", flush=True)


if __name__ == "__main__":
    unittest.main()
