"""기존 JPG로 COLMAP 매칭 전략의 전체 비용과 등록 범위를 비교하는 선택 실행 실험."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
from statistics import mean
import struct
import subprocess
import time
import unittest
from uuid import uuid4


def read_model_metrics(model_dir: Path, input_names: list[str]) -> dict:
    """보존된 모델에서 등록 목록·미등록 구간·점별 재투영 오차를 읽음."""
    names = set()
    with (model_dir / "images.bin").open("rb") as file:
        count = struct.unpack("<Q", file.read(8))[0]
        for _ in range(count):
            if len(file.read(64)) != 64:
                raise EOFError("등록 이미지 정보가 잘렸습니다")
            name = bytearray()
            while True:
                char = file.read(1)
                if not char:
                    raise EOFError("등록 이미지 이름이 잘렸습니다")
                if char == b"\0":
                    break
                name.extend(char)
            names.add(name.decode("utf-8"))
            points = struct.unpack("<Q", file.read(8))[0]
            file.seek(points * 24, 1)
    errors = []
    with (model_dir / "points3D.bin").open("rb") as file:
        points3d = struct.unpack("<Q", file.read(8))[0]
        for _ in range(points3d):
            errors.append(struct.unpack("<QdddBBBd", file.read(43))[-1])
            track_length = struct.unpack("<Q", file.read(8))[0]
            file.seek(track_length * 8, 1)
    longest = current = 0
    for name in input_names:
        current = 0 if name in names else current + 1
        longest = max(longest, current)
    return {
        "registered": len(names), "registered_names": sorted(names), "points3d": points3d,
        "longest_unregistered_frames": longest,
        "mean_point_reprojection_error_px": mean(errors) if errors else None,
    }


@unittest.skipUnless(
    os.getenv("BANGPICK_RUN_MATCHING_STRATEGY_TEST") == "1",
    "실제 COLMAP으로 네 조건을 비교할 때만 실행합니다.",
)
class MatchingStrategyExperimentTests(unittest.TestCase):
    def test_compare_four_strategies_with_shared_features(self):
        """특징점만 있는 공통 DB에서 네 조건을 각 1회 실행하고 검색 포함 시간을 측정함."""
        images = Path(os.environ["BANGPICK_TEST_IMAGES"]).resolve()
        vocabulary = Path(os.environ["BANGPICK_VOCAB_TREE"]).resolve()
        executable = shutil.which("colmap")
        self.assertIsNotNone(executable)
        self.assertTrue(images.is_dir())
        self.assertTrue(vocabulary.is_file())
        names = sorted(path.name for path in images.glob("*.jpg"))
        self.assertGreaterEqual(len(names), 2)
        output = Path(os.environ["BANGPICK_TEST_WORK_DIR"]).resolve() / f"matching-strategies-{uuid4().hex[:12]}"
        output.mkdir(parents=True)
        image_manifest = [{"name": name, "sha256": hashlib.sha256((images / name).read_bytes()).hexdigest()}
                          for name in names]
        (output / "input-images.json").write_text(json.dumps(image_manifest, indent=2), encoding="utf-8")

        def execute(command, log):
            started = time.perf_counter()
            with log.open("wb") as file:
                subprocess.run(command, check=True, stdin=subprocess.DEVNULL,
                               stdout=file, stderr=subprocess.STDOUT, timeout=900)
            return round(time.perf_counter() - started, 3)

        features_db = output / "features.db"
        reuse_path = os.getenv("BANGPICK_SHARED_FEATURE_RUN")
        if reuse_path:
            reuse = Path(reuse_path).resolve()
            self.assertEqual(json.loads((reuse / "input-images.json").read_text(encoding="utf-8")), image_manifest)
            shutil.copyfile(reuse / "features.db", features_db)
            common_features_seconds = json.loads((reuse / "results.json").read_text(encoding="utf-8"))["common_features_seconds"]
        else:
            common_features_seconds = execute(
                [executable, "feature_extractor", "--database_path", str(features_db),
                 "--image_path", str(images), "--ImageReader.single_camera", "1"],
                output / "feature_extractor.log",
            )
        with sqlite3.connect(features_db.as_uri() + "?mode=ro", uri=True) as database:
            self.assertEqual(database.execute("SELECT COUNT(*) FROM images").fetchone()[0], len(names))
            self.assertEqual(database.execute("SELECT COUNT(*) FROM matches").fetchone()[0], 0)
            self.assertEqual(database.execute("SELECT COUNT(*) FROM two_view_geometries").fetchone()[0], 0)
            self.assertEqual(database.execute("PRAGMA integrity_check").fetchall(), [("ok",)])

        report = {
            "images": len(names), "image_manifest": "input-images.json",
            "vocabulary_sha256": hashlib.sha256(vocabulary.read_bytes()).hexdigest(),
            "vocabulary_bytes": vocabulary.stat().st_size,
            "common_features_seconds": common_features_seconds,
            "feature_stage_reused_from": reuse_path,
            "timing_scope": "매칭 시간은 트리 로딩·색인 구성·검색·추가 매칭·기하 검증을 포함한 명령 전체 시간",
            "cache_policy": "OS 파일 캐시는 강제로 비우지 않음. 캐시 영향을 완전히 통제한 비교가 아님",
            "runs": [],
        }
        settings = [
            ("exhaustive", "exhaustive_matcher", []),
            ("sequential", "sequential_matcher", ["--SequentialMatching.loop_detection", "0"]),
            ("sequential_retrieval_every3_top50", "sequential_matcher",
             ["--SequentialMatching.loop_detection", "1", "--SequentialMatching.vocab_tree_path", str(vocabulary),
              "--SequentialMatching.loop_detection_period", "3", "--SequentialMatching.loop_detection_num_images", "50"]),
            ("sequential_retrieval_every1_top50", "sequential_matcher",
             ["--SequentialMatching.loop_detection", "1", "--SequentialMatching.vocab_tree_path", str(vocabulary),
              "--SequentialMatching.loop_detection_period", "1", "--SequentialMatching.loop_detection_num_images", "50"]),
        ]
        requested = os.getenv("BANGPICK_MATCHING_STRATEGIES")
        if requested:
            selected_labels = set(requested.split(","))
            self.assertTrue(selected_labels <= {label for label, _, _ in settings})
            settings = [setting for setting in settings if setting[0] in selected_labels]
        for label, matcher, options in settings:
            directory = output / label
            sparse = directory / "sparse"
            sparse.mkdir(parents=True)
            database_path = directory / "database.db"
            shutil.copyfile(features_db, database_path)
            command = [executable, matcher, "--database_path", str(database_path),
                       "--SiftMatching.gpu_index", "0", "--SiftMatching.max_num_matches", "12000"]
            if matcher == "sequential_matcher":
                command += ["--SequentialMatching.overlap", "10", "--SequentialMatching.quadratic_overlap", "1"]
            command += options
            row = {"strategy": label, "matcher_command": command}
            report["runs"].append(row)
            print(f"Matching strategy: {label}", flush=True)
            try:
                row["matching_seconds"] = execute(command, directory / "matching.log")
                with sqlite3.connect(database_path.as_uri() + "?mode=ro", uri=True) as database:
                    checks = database.execute("PRAGMA integrity_check").fetchall()
                    if checks != [("ok",)]:
                        raise sqlite3.DatabaseError(str(checks[:3]))
                row["database_integrity"] = "ok"
                row["mapper_seconds"] = execute(
                    [executable, "mapper", "--database_path", str(database_path),
                     "--image_path", str(images), "--output_path", str(sparse)],
                    directory / "mapper.log",
                )
                models = {path.name: read_model_metrics(path, names)
                          for path in sorted(sparse.iterdir()) if (path / "images.bin").is_file()}
                selected = max(models, key=lambda key: models[key]["registered"]) if models else None
                row.update(models=models, selected=selected)
                row["registered"] = models[selected]["registered"] if selected else 0
                row["longest_unregistered_frames"] = models[selected]["longest_unregistered_frames"] if selected else len(names)
                row["registered_ratio"] = row["registered"] / len(names)
                row["passed_temporary_gate"] = row["registered"] >= 100 and row["registered_ratio"] >= .2
                row["matching_mapper_seconds"] = round(row["matching_seconds"] + row["mapper_seconds"], 3)
                row["colmap_seconds_including_common_features"] = round(common_features_seconds + row["matching_mapper_seconds"], 3)
                with sqlite3.connect(database_path.as_uri() + "?mode=ro", uri=True) as database:
                    row["compared_pairs"] = database.execute("SELECT COUNT(*) FROM two_view_geometries").fetchone()[0]
                    row["verified_pairs"] = database.execute("SELECT COUNT(*) FROM two_view_geometries WHERE rows>0").fetchone()[0]
                row["state"] = "complete"
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired, sqlite3.DatabaseError) as error:
                row.update(state="execution_failed", error=str(error))
            finally:
                (output / "results.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(json.dumps({key: value for key, value in row.items() if key not in {"models", "matcher_command"}},
                             ensure_ascii=False), flush=True)

        self.assertTrue(all(row["state"] == "complete" for row in report["runs"]))
        print(f"Matching strategy results: {output}", flush=True)


if __name__ == "__main__":
    unittest.main()
