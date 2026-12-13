import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from analytics.__main__ import read_daily_csv


class CliTests(unittest.TestCase):
    def test_invalid_csv(self):
        inputs = [
            "day,kwh\n2025-01-01,3\n",
            "date,kwh\n2025-01-01,1,2\n",
            "date,kwh\n2025-01-01,nan\n",
            "date,kwh\n2025-01-01,-1\n",
            "date,kwh\n2025-01-01,inf\n",
            "date,kwh\n2025-01-01,1e12\n",
            "date,kwh\n20250101,2\n",
            "date,kwh\n2025-01-01,3\n2025-01-03,4\n",
            "date,kwh\n2025-01-01,3\n2025-01-01,4\n",
            "date,kwh\n2025-01-02,3\n2025-01-01,4\n",
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "data.csv"
            for payload in inputs:
                with self.subTest(payload=payload):
                    path.write_text(payload, encoding="utf-8")
                    with self.assertRaises(ValueError):
                        read_daily_csv(path)

    def test_example_reports_both_winners(self):
        scenarios = [("weekly", "seasonal_naive"), ("trend", "persistence")]
        for scenario, winner in scenarios:
            with self.subTest(scenario=scenario):
                out = subprocess.run(
                    [sys.executable, "-m", "analytics", f"analytics/data/{scenario}.csv", "--holdout", "14"],
                    capture_output=True, text=True, check=True,
                )
                result = json.loads(out.stdout)
                self.assertEqual(result["initial_history"]["days"], 14)
                self.assertEqual(result["initial_history"]["to"], "2025-01-14")
                self.assertEqual(result["holdout"]["from"], "2025-01-15")
                self.assertEqual(result["holdout"]["days"], 14)
                self.assertEqual(result["horizon_days"], 1)
                for metric in ("mae", "rmse"):
                    scores = result["metrics"]
                    self.assertEqual(min(scores, key=lambda k: scores[k][metric]), winner)

    def test_insufficient_initial_history_exits_without_report(self):
        r = subprocess.run(
            [sys.executable, "-m", "analytics", "analytics/data/weekly.csv", "--holdout", "22"],
            capture_output=True, text=True,
        )
        self.assertEqual(r.returncode, 2)
        self.assertEqual(r.stdout, "")
        self.assertIn("initial history", r.stderr)
