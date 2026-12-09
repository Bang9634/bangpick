"""움직임 기반 프레임 선택과 고정 6fps를 실제 COLMAP으로 비교하는 실험.

iVS3D의 Farneback 광학 흐름·변위 중앙값 아이디어를 참고함.
선택 간격·사진 수 예산은 이번 실험의 설정이며 운영 기준으로 확정하지 않음.
"""

import csv
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
import unittest

from test_adaptive_preprocessing import frame_selection_expression
from test_matching_strategies import read_model_metrics


def select_motion_frames(frames, threshold, *, min_interval=0.05, max_interval=0.5):
    """연속 원본 프레임의 변위 중앙값을 누적하고 기준을 넘으면 선택함."""
    if not math.isfinite(threshold) or threshold <= 0:
        raise ValueError("움직임 기준은 유한한 양수여야 합니다")
    if not 0 <= min_interval <= max_interval or not math.isfinite(max_interval) or max_interval <= 0:
        raise ValueError("프레임 선택 간격이 올바르지 않습니다")
    selected = []
    accumulated = 0.0
    last_time = None
    for frame in frames:
        if not selected:
            selected.append(frame)
            last_time = frame["time"]
            continue
        accumulated += frame["movement"]
        elapsed = frame["time"] - last_time
        if ((accumulated >= threshold and elapsed + 1e-9 >= min_interval)
                or elapsed + 1e-9 >= max_interval):
            selected.append(frame)
            last_time = frame["time"]
            accumulated = 0.0
    if frames and selected[-1]["index"] != frames[-1]["index"]:
        selected.append(frames[-1])
    return selected


def fit_motion_budget(frames, target):
    """COLMAP 결과를 보지 않고 사진 수만으로 움직임 기준값을 탐색함."""
    if target < 2:
        raise ValueError("목표 사진 수는 두 장 이상이어야 합니다")
    low, high = 1e-9, sum(frame["movement"] for frame in frames) + 1.0
    attempts = []
    for _ in range(42):
        threshold = (low + high) / 2
        selected = select_motion_frames(frames, threshold)
        attempts.append((threshold, len(selected)))
        if len(selected) > target:
            low = threshold
        else:
            high = threshold
    threshold, _ = min(attempts, key=lambda row: (abs(row[1] - target), -row[0]))
    return threshold, select_motion_frames(frames, threshold), attempts


class MotionSelectionTests(unittest.TestCase):
    def test_accumulated_motion_and_last_frame(self):
        frames = [{"index": i, "time": i / 10, "movement": 1.0} for i in range(11)]
        self.assertEqual([r["index"] for r in select_motion_frames(frames, 3)], [0, 3, 6, 9, 10])

    def test_stationary_section_keeps_maximum_interval(self):
        frames = [{"index": i, "time": i / 10, "movement": 0.0} for i in range(11)]
        self.assertEqual([r["index"] for r in select_motion_frames(frames, 2, max_interval=.3)],
                         [0, 3, 6, 9, 10])

    def test_high_motion_cannot_bypass_minimum_interval(self):
        frames = [{"index": i, "time": i / 100, "movement": 100.0} for i in range(11)]
        self.assertEqual([r["index"] for r in select_motion_frames(frames, 1)], [0, 5, 10])

    def test_invalid_settings_and_empty_input(self):
        self.assertEqual(select_motion_frames([], 1), [])
        for value in [0, -1, float("nan"), float("inf")]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                select_motion_frames([], value)

    def test_budget_fitting_preserves_order_and_both_ends(self):
        frames = [{"index": i, "time": i / 10, "movement": 1.0} for i in range(101)]
        _, selected, _ = fit_motion_budget(frames, 26)
        self.assertEqual(len(selected), 26)
        indices = [row["index"] for row in selected]
        self.assertEqual(indices, sorted(set(indices)))
        self.assertEqual((indices[0], indices[-1]), (0, 100))


@unittest.skipUnless(os.getenv("BANGPICK_RUN_MOTION_PREPROCESS_TEST") == "1",
                     "대표 영상의 움직임 기반 선택 비교를 요청한 경우에만 실행합니다")
class MotionPreprocessingExperimentTests(unittest.TestCase):
    def test_compare_fixed_and_two_motion_budgets(self):
        import cv2
        import numpy as np

        video = Path(os.environ["BANGPICK_TEST_VIDEO"]).resolve()
        output = Path(os.environ["BANGPICK_TEST_WORK_DIR"]).resolve()
        ffmpeg = os.environ["BANGPICK_TEST_FFMPEG"]
        colmap = os.environ["BANGPICK_TEST_COLMAP"]
        self.assertTrue(video.is_file())
        output.mkdir(parents=True, exist_ok=False)
        report = {
            "source_sha256": hashlib.sha256(video.read_bytes()).hexdigest(),
            "python": sys.version, "opencv": cv2.__version__, "numpy": np.__version__,
            "test_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "flow_resolution": [180, 320], "flow_statistic": "median displacement magnitude per original frame pair",
            "farneback": dict(pyr_scale=.5, levels=3, winsize=15, iterations=3, poly_n=5, poly_sigma=1.2, flags=0),
            "min_interval_seconds": .05, "max_interval_seconds": .5, "expanded_budget_factor": 1.5,
            "reference": "https://github.com/iVS3D/iVS3D/blob/master/doc/plugins.md#optical-flow-plugins",
            "scope": "1 run per condition; exhaustive COLMAP only, no sharpening/tonemapping/3DGS",
            "cache_policy": "fixed first, equal budget second, expanded third; caches not flushed",
            "coverage_proxy": "baseline original timestamps within 1/12 second of any registered original timestamp; not spatial coverage",
            "runs": [], "commands": [], "state": "running",
        }

        def save():
            temporary = output / "results.json.tmp"
            temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            temporary.replace(output / "results.json")

        def execute(command, logfile, timeout=1800):
            print(f"Running {logfile.parent.name}/{logfile.name}", flush=True)
            report["commands"].append(command)
            save()
            started = time.perf_counter()
            with logfile.open("wb") as log:
                subprocess.run(command, stdin=subprocess.DEVNULL, stdout=log,
                               stderr=subprocess.STDOUT, check=True, timeout=timeout)
            return time.perf_counter() - started

        try:
            # 전체 프레임 분석과 fps=6 선택 결과를 같은 디코딩 과정에서 기록함.
            graph = ("[0:V:0]scale=180:320,format=gray,showinfo@original,split=2[all][sample];"
                     "[sample]fps=6,showinfo@sampled[picked]")
            command = [ffmpeg, "-hide_banner", "-nostdin", "-i", str(video),
                       "-filter_complex", graph, "-map", "[all]", "-fps_mode", "passthrough",
                       "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1",
                       "-map", "[picked]", "-f", "null", "-"]
            report["commands"].append(command)
            save()
            started = time.perf_counter()
            movements = []
            previous_gray = None
            scan_log = output / "motion-scan.log"
            with scan_log.open("wb") as log:
                process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=log)
                try:
                    while True:
                        raw = process.stdout.read(180 * 320)
                        if not raw:
                            break
                        self.assertEqual(len(raw), 180 * 320)
                        gray = np.frombuffer(raw, dtype=np.uint8).reshape(320, 180).copy()
                        movement = 0.0
                        if previous_gray is not None:
                            flow = cv2.calcOpticalFlowFarneback(previous_gray, gray, None, **report["farneback"])
                            movement = float(np.median(np.linalg.norm(flow, axis=2)))
                        self.assertTrue(math.isfinite(movement) and movement >= 0)
                        movements.append(movement)
                        previous_gray = gray
                        if len(movements) % 300 == 0:
                            print(f"Optical flow: {len(movements)} original frames", flush=True)
                    self.assertEqual(process.wait(timeout=60), 0)
                finally:
                    process.stdout.close()
                    if process.poll() is None:
                        process.kill()
                        process.wait()
            report["motion_scan_seconds"] = time.perf_counter() - started
            frames, sampled = [], []
            pattern = re.compile(r"n:\s*(\d+).*?pts_time:([\d.eE+-]+).*?checksum:([0-9A-F]+)")
            for line in scan_log.read_text(encoding="utf-8", errors="replace").splitlines():
                match = pattern.search(line)
                if match:
                    row = {"index": int(match[1]), "time": float(match[2]), "checksum": match[3]}
                    (frames if "showinfo@original" in line else sampled).append(row)
            self.assertEqual(len(frames), len(movements))
            self.assertGreater(len(sampled), 1)
            for row, movement in zip(frames, movements):
                row["movement"] = movement
            by_checksum = {}
            for row in frames:
                by_checksum.setdefault(row["checksum"], []).append(row)
            baseline = [min(by_checksum[row["checksum"]], key=lambda item: abs(item["time"] - row["time"]))
                        for row in sampled]
            self.assertEqual(len({row["index"] for row in baseline}), len(baseline))
            budgets = [("motion_equal_budget", len(baseline)),
                       ("motion_expanded_budget", math.ceil(len(baseline) * 1.5))]
            settings = [("fixed_6fps", baseline, 0.0, None)]
            report["calibration"] = []
            for label, target in budgets:
                started = time.perf_counter()
                threshold, selected, attempts = fit_motion_budget(frames, target)
                seconds = time.perf_counter() - started
                report["calibration"].append({"condition": label, "target": target, "selected": len(selected),
                                              "threshold": threshold, "seconds": seconds, "attempts": attempts})
                settings.append((label, selected, seconds, threshold))
            with (output / "frame-movements.csv").open("w", newline="", encoding="utf-8") as file:
                writer = csv.DictWriter(file, fieldnames=["index", "time", "checksum", "movement"])
                writer.writeheader()
                writer.writerows(frames)
            report.update(source_frames=len(frames), baseline_images=len(baseline))
            save()

            for label, selected, calibration_seconds, threshold in settings:
                directory = output / label
                images, sparse = directory / "images", directory / "sparse"
                images.mkdir(parents=True)
                sparse.mkdir()
                indices = [frame["index"] for frame in selected]
                self.assertEqual(indices, sorted(set(indices)))
                with (directory / "selection.csv").open("w", newline="", encoding="utf-8") as file:
                    writer = csv.writer(file)
                    writer.writerow(["image", "source_frame", "source_pts", "movement"])
                    writer.writerows((f"frame_{i:06d}.jpg", frame["index"], frame["time"], frame["movement"])
                                     for i, frame in enumerate(selected, 1))
                intervals = [b["time"] - a["time"] for a, b in zip(selected, selected[1:])]
                row = {"condition": label, "images": len(selected), "threshold": threshold, "state": "running",
                       "interval_min": min(intervals), "interval_median": float(np.median(intervals)),
                       "interval_max": max(intervals), "calibration_seconds": calibration_seconds}
                report["runs"].append(row)
                expression = "fps=6" if label == "fixed_6fps" else frame_selection_expression(indices)
                (directory / "selection-filter.txt").write_text(expression, encoding="ascii")
                row["extraction_seconds"] = execute(
                    [ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror", "-i", str(video),
                     "-map", "0:V:0", "-vf", expression, "-fps_mode", "vfr", "-q:v", "2",
                     str(images / "frame_%06d.jpg")], directory / "extraction.log")
                names = sorted(path.name for path in images.glob("*.jpg"))
                self.assertEqual(len(names), len(selected))
                row["preprocessing_seconds"] = row["extraction_seconds"] + calibration_seconds + (
                    report["motion_scan_seconds"] if label != "fixed_6fps" else 0)
                database = directory / "database.db"
                row["features_seconds"] = execute(
                    [colmap, "feature_extractor", "--database_path", str(database),
                     "--image_path", str(images), "--ImageReader.single_camera", "1"], directory / "features.log")
                row["matching_seconds"] = execute(
                    [colmap, "exhaustive_matcher", "--database_path", str(database),
                     "--SiftMatching.max_num_matches", "12000", "--SiftMatching.gpu_index", "0"], directory / "matching.log")
                row["mapper_seconds"] = execute(
                    [colmap, "mapper", "--database_path", str(database), "--image_path", str(images),
                     "--output_path", str(sparse)], directory / "mapper.log")
                models = {path.name: read_model_metrics(path, names) for path in sorted(sparse.iterdir())
                          if (path / "images.bin").is_file()}
                best = max(models, key=lambda key: models[key]["registered"]) if models else None
                metrics = models[best] if best else {"registered": 0, "registered_names": [],
                                                    "longest_unregistered_frames": len(names)}
                row.update(metrics)
                row.update(models=models, selected_model=best, model_count=len(models),
                           registered_percent=metrics["registered"] * 100 / len(names))
                registered_names = set(metrics["registered_names"])
                registered_times = [frame["time"] for name, frame in zip(names, selected) if name in registered_names]
                # 서로 다른 사진 수는 공통 6fps 시각의 근접 등록 여부로도 비교함.
                # 시간상 근접 여부이며 실제 공간의 재구성 범위를 보장하지 않음.
                coverage = [any(abs(reference["time"] - timestamp) <= 1 / 12 + 1e-9 for timestamp in registered_times)
                            for reference in baseline]
                longest = current = 0
                for covered in coverage:
                    current = 0 if covered else current + 1
                    longest = max(longest, current)
                row.update(reference_covered_frames=sum(coverage), reference_total=len(baseline),
                           longest_uncovered_reference_frames=longest,
                           maximum_registered_time_gap=max((b-a for a, b in zip(registered_times, registered_times[1:])), default=None),
                           first_registered_time=registered_times[0] if registered_times else None,
                           last_registered_time=registered_times[-1] if registered_times else None)
                with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as db:
                    self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                    row["features"] = db.execute("SELECT SUM(rows) FROM keypoints").fetchone()[0]
                    row["verified_pairs"] = db.execute("SELECT COUNT(*) FROM two_view_geometries WHERE rows>0").fetchone()[0]
                row["jpeg_bytes"] = sum(path.stat().st_size for path in images.glob("*.jpg"))
                row["total_seconds"] = sum(row[key] for key in ["preprocessing_seconds", "features_seconds", "matching_seconds", "mapper_seconds"])
                row["state"] = "complete"
                save()
                print(json.dumps({key: value for key, value in row.items() if key not in {"models", "registered_names"}},
                                 ensure_ascii=False), flush=True)
            report["state"] = "complete"
        except BaseException as error:
            report.update(state="failed", error_type=type(error).__name__, error=str(error))
            raise
        finally:
            save()
        print(f"Motion experiment results: {output}", flush=True)


if __name__ == "__main__":
    unittest.main()
