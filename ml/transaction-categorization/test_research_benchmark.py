import json
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


class ResearchBenchmarkTest(unittest.TestCase):
    def test_benchmark_artifacts_calibration_and_parity_constraints(self):
        report_path = HERE / "research-comparison-report.json"
        artifact_path = HERE / "artifacts" / "spend_model_v2.json"
        if not report_path.exists() or not artifact_path.exists():
            subprocess.run([sys.executable, str(HERE / "research_benchmark.py")], check=True, cwd=str(HERE))

        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertFalse(report["corpus"]["personal_data_uploaded"])

        hybrid = report["models"]["word_char_structured_logistic"]
        self.assertGreaterEqual(hybrid["selective_precision"], 0.90)
        self.assertGreaterEqual(hybrid["macro_f1"], 0.90)
        self.assertLessEqual(hybrid["ece"], 0.12)
        self.assertGreaterEqual(hybrid["unseen_merchant_eval"]["selective_precision"], 0.85)

        raw = artifact_path.read_bytes()
        self.assertLess(len(raw), 180 * 1024)
        art = json.loads(raw.decode("utf-8"))
        self.assertEqual(art["model_version"], "spend_hybrid_linear_v2")
        self.assertIn("necessity_model", art)
        self.assertEqual(len(art["weights"]), len(art["vocab"]) + 6)


if __name__ == "__main__":
    unittest.main()
