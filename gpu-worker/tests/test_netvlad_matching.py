"""NetVLAD 상위 5장 검색과 기존 SIFT·COLMAP을 연결하는 선택 실행 실험."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import time
import unittest
from uuid import uuid4

from test_matching_strategies import read_model_metrics


@unittest.skipUnless(
    os.getenv("BANGPICK_RUN_NETVLAD_TEST") == "1",
    "NetVLAD 모델을 준비한 뒤 실제 GPU 비교 실험에서만 실행합니다.",
)
class NetvladMatchingExperimentTests(unittest.TestCase):
    def test_retrieve_top5_then_match_existing_sift_features(self):
        """같은 JPG·SIFT DB에서 검색 비용을 포함해 1회 측정하고 원본 결과를 보존함."""
        images = Path(os.environ["BANGPICK_TEST_IMAGES"]).resolve()
        shared = Path(os.environ["BANGPICK_SHARED_FEATURE_RUN"]).resolve()
        hloc = Path(os.environ["BANGPICK_HLOC_DIR"]).resolve()
        checkpoint = Path(os.environ["BANGPICK_NETVLAD_CHECKPOINT"]).resolve()
        executable = shutil.which("colmap")
        self.assertIsNotNone(executable)
        self.assertTrue(checkpoint.is_file())
        names = sorted(path.name for path in images.glob("*.jpg"))
        manifest = [{"name": name, "sha256": hashlib.sha256((images / name).read_bytes()).hexdigest()}
                    for name in names]
        self.assertEqual(manifest, json.loads((shared / "input-images.json").read_text(encoding="utf-8")))
        output = Path(os.environ["BANGPICK_TEST_WORK_DIR"]).resolve() / f"netvlad-top5-{uuid4().hex[:12]}"
        output.mkdir(parents=True)
        print(f"NetVLAD experiment: {output}", flush=True)
        (output / "input-images.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        database_path = output / "database.db"
        shutil.copyfile(shared / "features.db", database_path)
        with sqlite3.connect(database_path.as_uri() + "?mode=ro", uri=True) as database:
            self.assertEqual(database.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
            self.assertEqual(database.execute("SELECT COUNT(*) FROM matches").fetchone()[0], 0)
        previous = json.loads((shared / "results.json").read_text(encoding="utf-8"))
        report = {
            "images": len(names), "top_k": 5, "common_sift_seconds": previous["common_features_seconds"],
            "hloc_commit": subprocess.check_output(["git", "-C", str(hloc), "rev-parse", "HEAD"], text=True).strip(),
            "model": "VGG16-NetVLAD-Pitts30K", "checkpoint_sha256": hashlib.sha256(checkpoint.read_bytes()).hexdigest(),
            "checkpoint_source": os.environ.get("BANGPICK_NETVLAD_SOURCE", "local cache"),
            "resize_max": 1024, "descriptor_storage": "hloc default float16",
            "feature_stage_reused_from": str(shared), "commands": [], "state": "running",
            "timing_scope": "검색 단계는 Python 시작·라이브러리 로딩·모델 로딩·추론·검색·저장을 포함. 다운로드·설치·영상 추출 제외. OS 캐시는 비우지 않음.",
        }

        def execute(command, log):
            report["commands"].append(command)
            started = time.perf_counter()
            with log.open("wb") as file:
                subprocess.run(command, check=True, stdin=subprocess.DEVNULL, stdout=file,
                               stderr=subprocess.STDOUT, timeout=1200, env=environment)
            return round(time.perf_counter() - started, 3)

        environment = dict(os.environ)
        environment["PYTHONPATH"] = str(hloc) + os.pathsep + environment.get("PYTHONPATH", "")
        environment["PYTHONIOENCODING"] = "utf-8"
        environment["BANGPICK_NETVLAD_OUTPUT"] = str(output)
        # 공식 hloc 실행부를 별도 프로세스에서 호출하며 Windows 데이터 로더 재귀 실행을 막음.
        retrieval_script = '''
if __name__ == "__main__":
    import time
    started = time.perf_counter()
    import json, os
    from pathlib import Path
    import torch
    from hloc import extract_features, pairs_from_retrieval
    imported = time.perf_counter()
    output = Path(os.environ["BANGPICK_NETVLAD_OUTPUT"])
    features = extract_features.main(extract_features.confs["netvlad"],
        Path(os.environ["BANGPICK_TEST_IMAGES"]), output)
    torch.cuda.synchronize()
    extracted = time.perf_counter()
    pairs_from_retrieval.main(features, output / "retrieved-pairs.txt", num_matched=5)
    torch.cuda.synchronize()
    finished = time.perf_counter()
    stats = {"imports_seconds": imported-started,
             "model_loading_extraction_seconds": extracted-imported,
             "retrieval_seconds": finished-extracted,
             "peak_cuda_allocated_bytes": torch.cuda.max_memory_allocated()}
    (output / "retrieval-stages.json").write_text(json.dumps(stats, indent=2), encoding="utf-8")
'''
        try:
            report["netvlad_process_seconds"] = execute(
                [sys.executable, "-c", retrieval_script], output / "netvlad.log")
            report["retrieval_stages"] = json.loads((output / "retrieval-stages.json").read_text(encoding="utf-8"))
            raw_pairs = [line.split() for line in (output / "retrieved-pairs.txt").read_text().splitlines()]
            allowed = set(names)
            self.assertTrue(all(len(pair) == 2 and pair[0] != pair[1] and set(pair) <= allowed for pair in raw_pairs))
            pairs = sorted({tuple(sorted(pair)) for pair in raw_pairs})
            report.update(directed_selected_pairs=len(raw_pairs), unique_selected_pairs=len(pairs))
            pair_path = output / "unique-pairs.txt"
            pair_path.write_text("".join(f"{a} {b}\n" for a, b in pairs), encoding="utf-8")
            report["matching_seconds"] = execute(
                [executable, "matches_importer", "--database_path", str(database_path),
                 "--match_list_path", str(pair_path), "--match_type", "pairs",
                 "--SiftMatching.gpu_index", "0", "--SiftMatching.max_num_matches", "12000"],
                output / "matching.log")
            with sqlite3.connect(database_path.as_uri() + "?mode=ro", uri=True) as database:
                self.assertEqual(database.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                report["compared_pairs"] = database.execute("SELECT COUNT(*) FROM two_view_geometries").fetchone()[0]
                report["verified_pairs"] = database.execute("SELECT COUNT(*) FROM two_view_geometries WHERE rows>0").fetchone()[0]
            sparse = output / "sparse"
            sparse.mkdir()
            report["mapper_seconds"] = execute(
                [executable, "mapper", "--database_path", str(database_path),
                 "--image_path", str(images), "--output_path", str(sparse)], output / "mapper.log")
            models = {path.name: read_model_metrics(path, names)
                      for path in sorted(sparse.iterdir()) if (path / "images.bin").is_file()}
            selected = max(models, key=lambda key: models[key]["registered"]) if models else None
            report.update(models=models, selected=selected)
            report["registered"] = models[selected]["registered"] if selected else 0
            report["longest_unregistered_frames"] = models[selected]["longest_unregistered_frames"] if selected else len(names)
            report["registered_ratio"] = report["registered"] / len(names)
            report["total_seconds_including_common_sift"] = round(sum(report[key] for key in
                ["common_sift_seconds", "netvlad_process_seconds", "matching_seconds", "mapper_seconds"]), 3)
            report["state"] = "complete"
        except Exception as error:
            report.update(state="failed", error=f"{type(error).__name__}: {error}")
            raise
        finally:
            (output / "results.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(json.dumps({k: v for k, v in report.items() if k not in {"models", "commands"}},
                             ensure_ascii=False), flush=True)


if __name__ == "__main__":
    unittest.main()
