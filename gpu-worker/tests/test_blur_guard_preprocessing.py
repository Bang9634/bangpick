"""동적 추출 결과의 흐림 후보만 선명도·양쪽 연결성으로 보완하는 선택 실행 실험."""

import csv
import hashlib
import json
import math
import os
from pathlib import Path
import sqlite3
import subprocess
import time
import unittest

from test_adaptive_preprocessing import frame_selection_expression
from test_matching_strategies import read_model_metrics


def replacement_preserves_connections(left, right, original_left, original_right):
    """양쪽 기하 검증·분포가 기준을 넘고 기존 대응점 수보다 줄지 않아야 함."""
    return all(
        new["inliers"] >= max(20, old["inliers"])
        and new["inlier_ratio"] >= .35
        and new["occupied_cells"] >= 4
        for new, old in [(left, original_left), (right, original_right)]
    )


class BlurGuardPolicyTests(unittest.TestCase):
    def test_accepts_only_when_both_sides_are_valid(self):
        valid = dict(inliers=30, inlier_ratio=.6, occupied_cells=6)
        old = dict(inliers=20)
        self.assertTrue(replacement_preserves_connections(valid, valid, old, old))
        for invalid in [dict(inliers=19, inlier_ratio=.9, occupied_cells=8),
                        dict(inliers=30, inlier_ratio=.3, occupied_cells=8),
                        dict(inliers=30, inlier_ratio=.9, occupied_cells=3)]:
            self.assertFalse(replacement_preserves_connections(valid, invalid, old, old))
            self.assertFalse(replacement_preserves_connections(invalid, valid, old, old))

    def test_rejects_replacement_that_reduces_existing_inliers(self):
        new = dict(inliers=30, inlier_ratio=.8, occupied_cells=8)
        self.assertFalse(replacement_preserves_connections(new, new, dict(inliers=31), dict(inliers=20)))


@unittest.skipUnless(os.getenv("BANGPICK_RUN_BLUR_GUARD_TEST") == "1",
                     "대표 영상의 흐림 후보 보완 실험을 요청한 경우에만 실행합니다")
class BlurGuardExperimentTests(unittest.TestCase):
    def test_dynamic_frames_with_local_sharpness_and_geometry_guard(self):
        import cv2
        import numpy as np
        from PIL import Image, ImageOps, ImageDraw

        cv2.setNumThreads(4)
        cv2.setRNGSeed(20261207)
        source = Path(os.environ["BANGPICK_TEST_VIDEO"]).resolve()
        previous_root = Path(os.environ["BANGPICK_MOTION_RESULT_DIR"]).resolve()
        output = Path(os.environ["BANGPICK_TEST_WORK_DIR"]).resolve()
        ffmpeg, colmap = os.environ["BANGPICK_TEST_FFMPEG"], os.environ["BANGPICK_TEST_COLMAP"]
        previous = json.loads((previous_root / "results.json").read_text(encoding="utf-8"))
        baseline = next(row for row in previous["runs"] if row["condition"] == "motion_expanded_budget")
        source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
        self.assertEqual(previous["source_sha256"], source_hash)
        with (previous_root / "motion_expanded_budget/selection.csv").open(encoding="utf-8") as file:
            selection = list(csv.DictReader(file))
        with (previous_root / "frame-movements.csv").open(encoding="utf-8") as file:
            original = list(csv.DictReader(file))
        indices = [int(row["source_frame"]) for row in selection]
        timestamps = np.array([float(row["time"]) for row in original])
        self.assertEqual(len(indices), baseline["images"])
        output.mkdir(parents=True, exist_ok=False)
        report = dict(state="running", source_sha256=source_hash, baseline=baseline,
                      test_sha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                      config=dict(score_resolution=[360, 640], bottom_quantile=.25, minimum_score_gain=1.3,
                                  search_seconds=.15, max_candidates=3, maximum_neighbor_gap=.534,
                                  sift_features=1200, lowe_ratio=.75, minimum_inliers=20,
                                  minimum_inlier_ratio=.35, minimum_grid_cells=4,
                                  fundamental_method="USAC_MAGSAC", pixel_threshold=1.5,
                                  confidence=.999, max_iterations=3000, mutual_ratio_matches=True,
                                  cv_threads=4, seed=20261207),
                      scope="experimental blur candidates, not ground-truth blur labels; one modified COLMAP run vs saved baseline",
                      timing="modified total includes saved baseline flow-analysis cost; modified JPG extraction and all COLMAP stages freshly executed",
                      commands=[], decisions=[])

        def save():
            p = output / "results.json.tmp"
            p.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            p.replace(output / "results.json")

        def execute(command, log):
            print(f"Running {log.name}", flush=True)
            report["commands"].append(command)
            save()
            start = time.perf_counter()
            with log.open("wb") as file:
                subprocess.run(command, stdin=subprocess.DEVNULL, stdout=file, stderr=subprocess.STDOUT,
                               check=True, timeout=1800)
            return time.perf_counter() - start

        try:
            started = time.perf_counter()
            # 원본을 손대지 않고 분석용 회색조만 별도 디스크 버퍼에 보관함.
            cache = np.memmap(output / "analysis-frames.gray", dtype=np.uint8, mode="w+",
                              shape=(len(original), 640, 360))
            scores = np.empty(len(original), dtype=float)
            command = [ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error", "-i", str(source),
                       "-map", "0:V:0", "-vf", "scale=360:640,format=gray", "-fps_mode", "passthrough",
                       "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]
            report["commands"].append(command)
            with (output / "analysis.log").open("wb") as log:
                process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=log)
                try:
                    for i in range(len(original)):
                        raw = process.stdout.read(360 * 640)
                        self.assertEqual(len(raw), 360 * 640)
                        gray = np.frombuffer(raw, dtype=np.uint8).reshape(640, 360)
                        cache[i] = gray
                        scores[i] = cv2.Laplacian(gray, cv2.CV_64F, ksize=1).var()
                    self.assertEqual(process.stdout.read(1), b"")
                    self.assertEqual(process.wait(timeout=60), 0)
                finally:
                    process.stdout.close()
                    if process.poll() is None:
                        process.kill()
                        process.wait()
            cache.flush()
            report["scan_seconds"] = time.perf_counter() - started
            threshold = float(np.quantile(scores[indices], .25))
            report["low_score_threshold"] = threshold
            sift = cv2.SIFT_create(nfeatures=1200)
            matcher = cv2.BFMatcher(cv2.NORM_L2)
            features, pairs = {}, {}

            def feature(index):
                if index not in features:
                    keypoints, descriptors = sift.detectAndCompute(np.asarray(cache[index]), None)
                    features[index] = (np.array([point.pt for point in keypoints], dtype=np.float32), descriptors)
                return features[index]

            def connection(a, b):
                if (a, b) in pairs:
                    return pairs[a, b]
                result = dict(inliers=0, inlier_ratio=0., occupied_cells=0)
                pa, da = feature(a)
                pb, db = feature(b)
                if da is not None and db is not None and min(len(da), len(db)) >= 8:
                    matches = [m for pair in matcher.knnMatch(da, db, k=2) if len(pair) == 2
                               for m, n in [pair] if m.distance < .75 * n.distance]
                    backward = {(m.trainIdx, m.queryIdx) for pair in matcher.knnMatch(db, da, k=2)
                                if len(pair) == 2 for m, n in [pair] if m.distance < .75 * n.distance}
                    matches = [m for m in matches if (m.queryIdx, m.trainIdx) in backward]
                    if len(matches) >= 8:
                        xa = np.float32([pa[m.queryIdx] for m in matches])
                        xb = np.float32([pb[m.trainIdx] for m in matches])
                        try:
                            matrix, mask = cv2.findFundamentalMat(xa, xb, cv2.USAC_MAGSAC, 1.5, .999, 3000)
                        except cv2.error as error:
                            # 기하 모델을 계산할 수 없는 쌍은 연결 통과로 취급하지 않음.
                            result["fit_error"] = error.err
                            pairs[a, b] = result
                            return result
                        if matrix is not None and mask is not None:
                            inliers = mask.ravel().astype(bool)
                            def cells(points):
                                grid = np.clip((points / [360, 640] * 4).astype(int), 0, 3)
                                return len(set(map(tuple, grid.tolist())))
                            result = dict(inliers=int(inliers.sum()), inlier_ratio=float(inliers.mean()),
                                          occupied_cells=min(cells(xa[inliers]), cells(xb[inliers])))
                pairs[a, b] = result
                return result

            selected = indices.copy()
            selection_started = time.perf_counter()
            for position in range(1, len(indices) - 1):
                current = indices[position]
                if scores[current] > threshold:
                    continue
                left, right = selected[position - 1], selected[position + 1]
                candidates = [i for i in range(left + 1, right)
                              if i != current and abs(timestamps[i] - timestamps[current]) <= .15
                              and timestamps[i] - timestamps[left] <= .534
                              and timestamps[right] - timestamps[i] <= .534
                              and scores[i] >= max(scores[current] * 1.3, scores[current] + 1e-9)]
                if not candidates:
                    continue
                candidates = sorted(candidates, key=lambda i: (-scores[i], abs(timestamps[i]-timestamps[current])))[:3]
                old_left, old_right = connection(left, current), connection(current, right)
                decision = dict(position=position, name=selection[position]["image"], original_frame=current,
                                original_time=float(timestamps[current]), original_score=float(scores[current]),
                                original_left=old_left, original_right=old_right, candidates=[], changed=False)
                for candidate in candidates:
                    candidate_left, candidate_right = connection(left, candidate), connection(candidate, right)
                    passed = replacement_preserves_connections(candidate_left, candidate_right, old_left, old_right)
                    decision["candidates"].append(dict(frame=candidate, time=float(timestamps[candidate]),
                                                      score=float(scores[candidate]), left=candidate_left,
                                                      right=candidate_right, accepted=passed))
                    if passed:
                        selected[position] = candidate
                        decision.update(changed=True, selected_frame=candidate, selected_score=float(scores[candidate]))
                        break
                report["decisions"].append(decision)
                print(f"Candidate {position+1}/{len(indices)}: {'replaced' if decision['changed'] else 'kept'}", flush=True)
                save()
            report["selection_seconds"] = time.perf_counter() - selection_started
            report["additional_analysis_seconds"] = time.perf_counter() - started
            changed = [d for d in report["decisions"] if d["changed"]]
            report.update(low_score_candidates=int(np.sum(scores[indices] <= threshold)),
                          evaluated_candidates=len(report["decisions"]), replaced_frames=len(changed),
                          cached_feature_frames=len(features), verified_neighbor_pairs=len(pairs))
            self.assertEqual(selected, sorted(set(selected)))
            self.assertEqual(len(selected), len(indices))
            with (output / "selection.csv").open("w", newline="", encoding="utf-8") as file:
                writer = csv.writer(file)
                writer.writerow(["image", "original_frame", "source_frame", "source_pts", "original_score", "selected_score"])
                writer.writerows((old["image"], before, after, float(timestamps[after]), float(scores[before]), float(scores[after]))
                                 for old, before, after in zip(selection, indices, selected))
            save()
            if not changed:
                report.update(state="complete", colmap_executed=False,
                              conclusion="No candidate satisfied both sharpness and connectivity; original frames retained")
                return
            images, sparse = output / "images", output / "sparse"
            images.mkdir(); sparse.mkdir()
            extraction = execute([ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror", "-i", str(source),
                                  "-map", "0:V:0", "-vf", frame_selection_expression(selected), "-fps_mode", "vfr",
                                  "-q:v", "2", str(images / "frame_%06d.jpg")], output / "extraction.log")
            names = sorted(p.name for p in images.glob("*.jpg"))
            self.assertEqual(len(names), len(indices))
            row = dict(condition="motion_743_blur_guard", images=len(names), state="running",
                       preprocessing_seconds=baseline["preprocessing_seconds"] - baseline["extraction_seconds"]
                       + report["additional_analysis_seconds"] + extraction)
            report["modified"] = row
            db = output / "database.db"
            row["features_seconds"] = execute([colmap, "feature_extractor", "--database_path", str(db), "--image_path", str(images),
                                                "--ImageReader.single_camera", "1"], output / "features.log")
            row["matching_seconds"] = execute([colmap, "exhaustive_matcher", "--database_path", str(db), "--SiftMatching.max_num_matches", "12000",
                                                "--SiftMatching.gpu_index", "0"], output / "matching.log")
            row["mapper_seconds"] = execute([colmap, "mapper", "--database_path", str(db), "--image_path", str(images),
                                              "--output_path", str(sparse)], output / "mapper.log")
            models = {p.name: read_model_metrics(p, names) for p in sparse.iterdir() if (p / "images.bin").is_file()}
            self.assertTrue(models)
            best = max(models, key=lambda k: models[k]["registered"])
            row.update(models[best]); row.update(selected_model=best, model_count=len(models), models=models,
                                                registered_percent=row["registered"] * 100 / len(names))
            registered = set(row["registered_names"])
            times = [float(timestamps[index]) for name, index in zip(names, selected) if name in registered]
            row["maximum_registered_time_gap"] = max((b-a for a,b in zip(times,times[1:])),default=None)
            row["temporal_coverage"] = {}
            for width in [.5, 1, 2]:
                total = math.floor(timestamps[-1] / width) + 1
                covered = {int(t // width) for t in times}
                row["temporal_coverage"][str(width)] = dict(covered_bins=len(covered), total_bins=total)
            with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as database:
                self.assertEqual(database.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                row["verified_pairs"] = database.execute("SELECT COUNT(*) FROM two_view_geometries WHERE rows>0").fetchone()[0]
            row["total_seconds"] = sum(row[k] for k in ["preprocessing_seconds", "features_seconds", "matching_seconds", "mapper_seconds"])
            row["state"] = "complete"
            report.update(state="complete", colmap_executed=True)
            sheet = Image.new("RGB", (420, 370 * min(6, len(changed)) + 35), "white")
            draw = ImageDraw.Draw(sheet); draw.text((10,10),"Original dynamic / Blur guard",fill="black")
            for i, decision in enumerate(changed[:6]):
                for j,path in enumerate([previous_root / "motion_expanded_budget/images" / decision["name"], images / decision["name"]]):
                    with Image.open(path) as photo: sheet.paste(ImageOps.contain(photo,(180,320)),(j*210+10,i*370+35))
                draw.text((10,i*370+357),f"{decision['name']} source {decision['original_frame']} -> {decision['selected_frame']}",fill="black")
            sheet.save(output / "replaced-frame-preview.jpg",quality=92)
            print(json.dumps({k:v for k,v in row.items() if k not in {"models","registered_names"}},ensure_ascii=False),flush=True)
        except BaseException as error:
            report.update(state="failed", error_type=type(error).__name__, error=str(error))
            raise
        finally:
            save()
        print(f"Blur guard results: {output}",flush=True)


if __name__ == "__main__":
    unittest.main()
