import io
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from analytics.compare import compare
from analytics.uci_household import Day, MEMBER, choose_window, compare_calendar, prepare, read_days, START


def samples(day="4/1/2010", power="0.5"):
    return [f"{day};{i // 60:02d}:{i % 60:02d}:00;{power}" for i in range(1440)]


def source(rows):
    return io.StringIO("Date;Time;Global_active_power\n" + "\n".join(rows))


class CoverageTests(unittest.TestCase):
    def test_full_day(self):
        found = read_days(source(samples()))
        self.assertTrue(found[START].complete)
        self.assertEqual(found[START].power_sum / 60, 12)

    def test_absent_or_invalid_reading_rejects_day(self):
        for power in ("?", "", "NaN", "-0.01"):
            with self.subTest(power=power):
                rows = samples()
                rows[-1] = rows[-1].rsplit(";", 1)[0] + ";" + power
                self.assertFalse(read_days(source(rows))[START].complete)
        self.assertFalse(read_days(source(samples()[:-1]))[START].complete)

    def test_same_number_of_rows_cannot_hide_duplicate(self):
        rows = samples()
        rows[-1] = rows[-2]
        day = read_days(source(rows))[START]
        self.assertTrue(day.duplicate)
        self.assertFalse(day.complete)

    def test_first_complete_window_does_not_skip_gaps(self):
        d = date(2010, 1, 4)
        complete = Day(count=1440, valid=1440)
        days = {d + timedelta(days=k): complete for k in (0, 2, 3, 4, 5, 6)}
        self.assertEqual(choose_window(days, d, d + timedelta(days=6), 3),
                         [d + timedelta(days=k) for k in (2, 3, 4)])
        with self.assertRaisesRegex(ValueError, "nenhuma janela"):
            choose_window(days, d, d + timedelta(days=3), 3)

    def test_archive_to_daily_csv_and_no_overwrite(self):
        with TemporaryDirectory() as path:
            archive = Path(path) / "test.zip"
            daily = Path(path) / "daily.csv"
            rows = [s for k in range(56)
                    for s in samples((START + timedelta(days=k)).strftime("%d/%m/%Y"))]
            with ZipFile(archive, "w") as z:
                z.writestr(MEMBER, source(rows).getvalue())
            dates, _ = prepare(archive, daily)
            self.assertEqual(len(dates), 56)
            with daily.open() as f:
                self.assertEqual(f.readline().strip(), "date,kwh")
                self.assertEqual(f.readline().strip(), "2010-01-04,12.000000")
            with self.assertRaises(FileExistsError):
                prepare(archive, daily)

    def test_calendar_agrees_with_regular_comparison_on_complete_series(self):
        values = [10 + i % 7 for i in range(56)]
        days = {START + timedelta(days=i): Day(count=1440, valid=1440, power_sum=Decimal(n * 60))
                for i, n in enumerate(values)}
        got = compare_calendar(days)
        self.assertEqual(got["days_scored"], 28)
        expected = compare(values, 28, 3, 7)
        for name in got["metrics"]:
            for metric in ("mae", "rmse"):
                self.assertAlmostEqual(got["metrics"][name][metric], expected[name][metric])

    def test_calendar_excludes_the_same_dates_for_every_method(self):
        days = {START + timedelta(days=i): Day(count=1440, valid=1440, power_sum=Decimal(600))
                for i in range(56) if i != 32}
        got = compare_calendar(days)
        self.assertEqual(got["days_scored"], 23)
        self.assertEqual(len(got["excluded_dates"]), 5)
        self.assertTrue(all(m["mae"] == 0 for m in got["metrics"].values()))

    def test_calendar_with_too_few_days_produces_no_metrics(self):
        got = compare_calendar({})
        self.assertEqual(got["status"], "insufficient_coverage")
        self.assertEqual(got["metrics"], {})
