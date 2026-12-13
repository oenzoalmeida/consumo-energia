"""Run with python -m analytics; no network or extra dependencies."""
import argparse
import csv
from datetime import date, timedelta
import json
import math
from pathlib import Path

from .compare import compare


def read_daily_csv(path):
    dates, values = [], []
    with path.open(encoding="utf-8-sig", newline="") as source:
        rows = csv.reader(source, strict=True)
        if next(rows, None) != ["date", "kwh"]:
            raise ValueError("CSV header must be date,kwh")
        for row in rows:
            line = rows.line_num
            if len(row) != 2:
                raise ValueError(f"line {line}: expected exactly two fields")
            try:
                day = date.fromisoformat(row[0])
                amount = float(row[1])
            except ValueError:
                raise ValueError(f"line {line}: invalid date or kWh") from None
            if day.isoformat() != row[0] or not math.isfinite(amount) or not 0 <= amount <= 1e9:
                raise ValueError(f"line {line}: use YYYY-MM-DD and kWh between 0 and 1e9")
            if dates and day - dates[-1] != timedelta(days=1):
                raise ValueError(f"line {line}: dates must be consecutive and strictly increasing")
            dates.append(day)
            values.append(amount)
    return dates, values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file", type=Path)
    parser.add_argument("--holdout", type=int, required=True, help="number of final days to score")
    parser.add_argument("--window", type=int, default=3, help="moving-average lookback, fixed before scoring")
    parser.add_argument("--season", type=int, default=7, help="seasonal lookback, fixed before scoring")
    args = parser.parse_args()
    try:
        dates, values = read_daily_csv(args.csv_file)
        candidates = compare(values, args.holdout, args.window, args.season)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(2, f"EnergyLab: {error}\n")
    start = len(dates) - args.holdout
    report = {
        "unit": "kWh",
        "horizon_days": 1,
        "initial_history": {"from": dates[0].isoformat(), "to": dates[start - 1].isoformat(), "days": start},
        "holdout": {"from": dates[start].isoformat(), "to": dates[-1].isoformat(), "days": args.holdout},
        "moving_average_window": args.window,
        "seasonal_lag": args.season,
        "metrics": {name: {key: scored[key] for key in ("mae", "rmse")} for name, scored in candidates.items()},
    }
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
