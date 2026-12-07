"""같은 영상의 고정 9fps와 보존된 동적 743장 결과를 비교하는 실험."""

import csv
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import unittest

from test_matching_strategies import read_model_metrics


@unittest.skipUnless(os.getenv("BANGPICK_RUN_FIXED9_COMPARISON") == "1",
                     "고정 9fps와 동적 추출을 실제 COLMAP으로 비교할 때만 실행합니다")
class Fixed9MotionComparisonTests(unittest.TestCase):
    def test_fixed9_against_saved_motion_result(self):
        video = Path(os.environ["BANGPICK_TEST_VIDEO"]).resolve()
        output = Path(os.environ["BANGPICK_TEST_WORK_DIR"]).resolve()
        previous_root = Path(os.environ["BANGPICK_MOTION_RESULT_DIR"]).resolve()
        ffmpeg = os.environ["BANGPICK_TEST_FFMPEG"]
        colmap = os.environ["BANGPICK_TEST_COLMAP"]
        previous = json.loads((previous_root / "results.json").read_text(encoding="utf-8"))
        dynamic = next(row for row in previous["runs"] if row["condition"] == "motion_expanded_budget")
        self.assertEqual(previous["state"], "complete")
        self.assertEqual(dynamic["state"], "complete")
        source_hash = hashlib.sha256(video.read_bytes()).hexdigest()
        self.assertEqual(source_hash, previous["source_sha256"])
        output.mkdir(parents=True, exist_ok=False)
        directory = output / "fixed_9fps"
        images, sparse = directory / "images", directory / "sparse"
        images.mkdir(parents=True)
        sparse.mkdir()
        row = {"condition": "fixed_9fps", "state": "running", "fps": 9}
        report = {
            "source_sha256": source_hash, "python": sys.version,
            "test_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "state": "running", "runs": [row], "commands": [],
            "comparison": "fixed 9fps freshly executed vs previously completed motion 743 images",
            "dynamic_reference_result_sha256": hashlib.sha256((previous_root / "results.json").read_bytes()).hexdigest(),
            "scope": "COLMAP only; no 3DGS or backend/storage calls",
            "timing": "fixed preprocessing includes JPG extraction only; timestamp diagnostic excluded; motion cost retains original full flow scan",
            "limitations": "single trial, no fixed seed or cache flush, conditions not interleaved",
        }

        def save():
            temporary = output / "results.json.tmp"
            temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            temporary.replace(output / "results.json")

        def execute(command, log_path):
            print(f"Running {log_path.name}", flush=True)
            report["commands"].append(command)
            save()
            started = time.perf_counter()
            with log_path.open("wb") as log:
                subprocess.run(command, check=True, stdin=subprocess.DEVNULL, stdout=log,
                               stderr=subprocess.STDOUT, timeout=1800)
            return time.perf_counter() - started

        try:
            # 사진 번호와 원본 촬영 시각을 대응시키는 실험 진단임.
            # 운영상 JPG 추출에 필요한 단계는 아니므로 전처리 시간에서 제외함.
            scan_log = directory / "timestamp-diagnostic.log"
            report["timestamp_diagnostic_seconds"] = execute(
                [ffmpeg, "-hide_banner", "-nostdin", "-i", str(video), "-map", "0:V:0",
                 "-vf", "scale=180:320,format=gray,showinfo@original,fps=9,showinfo@sampled",
                 "-f", "null", "-"], scan_log)
            original, sampled = [], []
            pattern = re.compile(r"n:\s*(\d+).*?pts_time:([\d.eE+-]+).*?checksum:([0-9A-F]+)")
            for line in scan_log.read_text(encoding="utf-8", errors="replace").splitlines():
                match = pattern.search(line)
                if match:
                    frame = {"index": int(match[1]), "time": float(match[2]), "checksum": match[3]}
                    (original if "showinfo@original" in line else sampled).append(frame)
            by_checksum = {}
            for frame in original:
                by_checksum.setdefault(frame["checksum"], []).append(frame)
            selected = [min(by_checksum[frame["checksum"]], key=lambda item: abs(item["time"] - frame["time"]))
                        for frame in sampled]
            self.assertEqual(len(selected), dynamic["images"], "사진 수가 다르면 같은 장수의 비교가 아닙니다")
            self.assertEqual(len({frame["index"] for frame in selected}), len(selected))
            with (directory / "selection.csv").open("w", newline="", encoding="utf-8") as file:
                writer = csv.writer(file)
                writer.writerow(["image", "source_frame", "source_pts"])
                writer.writerows((f"frame_{i:06d}.jpg", frame["index"], frame["time"])
                                 for i, frame in enumerate(selected, 1))
            row["extraction_seconds"] = execute(
                [ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror", "-i", str(video),
                 "-map", "0:V:0", "-vf", "fps=9", "-q:v", "2", "-fps_mode", "vfr",
                 str(images / "frame_%06d.jpg")], directory / "extraction.log")
            names = sorted(path.name for path in images.glob("*.jpg"))
            self.assertEqual(len(names), len(selected))
            row.update(images=len(names), preprocessing_seconds=row["extraction_seconds"])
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
            self.assertTrue(models, "COLMAP이 모델을 생성하지 못했습니다")
            best = max(models, key=lambda key: models[key]["registered"])
            row.update(models[best])
            row.update(models=models, selected_model=best, model_count=len(models),
                       registered_percent=row["registered"] * 100 / len(names))
            registered = set(row["registered_names"])
            times = [frame["time"] for name, frame in zip(names, selected) if name in registered]
            row.update(maximum_registered_time_gap=max((b-a for a, b in zip(times, times[1:])), default=None),
                       first_registered_time=times[0] if times else None, last_registered_time=times[-1] if times else None)
            with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as db:
                self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                row["features"] = db.execute("SELECT SUM(rows) FROM keypoints").fetchone()[0]
                row["verified_pairs"] = db.execute("SELECT COUNT(*) FROM two_view_geometries WHERE rows>0").fetchone()[0]
            row["jpeg_bytes"] = sum(path.stat().st_size for path in images.glob("*.jpg"))
            row["total_seconds"] = sum(row[key] for key in ["preprocessing_seconds", "features_seconds", "matching_seconds", "mapper_seconds"])
            row["state"] = "complete"
            # 정렬 뷰어가 두 모델을 읽을 수 있도록 이전 선택 모델과 목록만 복사함.
            # 동적 결과의 DB·JPG·학습은 다시 만들지 않음.
            copied = json.loads(json.dumps(dynamic))
            copied["reused_previous_result"] = True
            dynamic_dir = output / copied["condition"]
            shutil.copytree(previous_root / copied["condition"] / "sparse" / copied["selected_model"],
                            dynamic_dir / "sparse" / copied["selected_model"])
            shutil.copyfile(previous_root / copied["condition"] / "selection.csv", dynamic_dir / "selection.csv")
            report["runs"].append(copied)
            with (previous_root / "fixed_6fps" / "selection.csv").open(encoding="utf-8") as file:
                reference_times = [float(frame["source_pts"]) for frame in csv.DictReader(file)]
            for condition in report["runs"]:
                with (output / condition["condition"] / "selection.csv").open(encoding="utf-8") as file:
                    frames = list(csv.DictReader(file))
                registered = set(condition["registered_names"])
                times = [float(frame["source_pts"]) for frame in frames if frame["image"] in registered]
                coverage = [any(abs(t-reference) <= 1/12 + 1e-9 for t in times) for reference in reference_times]
                condition.update(reference_covered_frames=sum(coverage), reference_total=len(reference_times))
                bins = {}
                for width in [.5, 1, 2]:
                    total = math.floor(original[-1]["time"] / width) + 1
                    covered = {int(t // width) for t in times}
                    longest = current = 0
                    for i in range(total):
                        current = 0 if i in covered else current + 1
                        longest = max(longest, current)
                    bins[str(width)] = {"covered_bins": len(covered), "total_bins": total, "longest_uncovered_bins": longest}
                condition["temporal_coverage"] = bins
            report["state"] = "complete"
            print(json.dumps({key: value for key, value in row.items() if key not in {"models", "registered_names"}},
                             ensure_ascii=False), flush=True)
        except BaseException as error:
            report.update(state="failed", error_type=type(error).__name__, error=str(error))
            raise
        finally:
            save()
        print(f"Comparison results: {output}", flush=True)


if __name__ == "__main__":
    unittest.main()
