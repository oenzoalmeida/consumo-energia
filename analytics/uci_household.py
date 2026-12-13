"""Prepare the fixed UCI #235 benchmark for python -m analytics."""
import argparse
import csv
import json
import math
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from io import TextIOWrapper
from pathlib import Path
from statistics import mean
from zipfile import BadZipFile, ZipFile

START = date(2010, 1, 4)
LAST = date(2010, 4, 30)
SECONDARY_START = date(2007, 1, 1)
SECONDARY_LAST = date(2010, 11, 30)
DAYS = 56
MINUTES = 1440
MEMBER = "household_power_consumption.txt"
HEADER = ("Date", "Time", "Global_active_power")


@dataclass
class Day:
    seen: int = 0
    count: int = 0
    valid: int = 0
    duplicate: bool = False
    malformed_time: bool = False
    power_sum: Decimal = Decimal(0)

    @property
    def complete(self):
        return self.count == MINUTES and self.valid == MINUTES and not (self.duplicate or self.malformed_time)


def read_days(source, first=START, last=LAST):
    result = {}
    reader = csv.reader(source, delimiter=";")
    if tuple(next(reader, ())[:3]) != HEADER:
        raise ValueError("cabeçalho não corresponde ao UCI #235")
    for row in reader:
        if not row:
            continue
        try:
            d, m, y = map(int, row[0].split("/"))
            day = date(y, m, d)
        except ValueError:
            raise ValueError(f"data inválida na linha {reader.line_num}") from None
        if not first <= day <= last:
            continue
        item = result.setdefault(day, Day())
        item.count += 1
        try:
            h, m, s = map(int, row[1].split(":"))
        except (IndexError, ValueError):
            item.malformed_time = True
            continue
        if not (0 <= h < 24 and 0 <= m < 60 and s == 0):
            item.malformed_time = True
            continue
        mask = 1 << (h * 60 + m)
        if item.seen & mask:
            item.duplicate = True
            continue
        item.seen |= mask
        try:
            value = Decimal(row[2])
        except (IndexError, InvalidOperation):
            continue
        if not value.is_finite() or not 0 <= value <= 1e6:
            continue
        item.valid += 1
        item.power_sum += value
    return result


def choose_window(days, first=START, last=LAST, length=DAYS):
    """First complete consecutive window, selected by coverage alone."""
    run = []
    for offset in range((last - first).days + 1):
        day = first + timedelta(days=offset)
        item = days.get(day)
        if item is not None and item.complete:
            run.append(day)
            if len(run) == length:
                return run
        else:
            run = []
    raise ValueError(f"nenhuma janela de {length} dias tem cobertura completa")


def archive_days(archive, first, last):
    with ZipFile(archive) as z:
        with TextIOWrapper(z.open(MEMBER), encoding="ascii", newline="") as source:
            return read_days(source, first, last)


def daily_kwh(day):
    return float(format(day.power_sum / Decimal(60), ".6f"))


def compare_calendar(days, first=START):
    """Score only dates where the actual and every method's lags are valid."""
    samples = {day: daily_kwh(summary) for day, summary in days.items() if summary.complete}
    retained, excluded = [], []
    errors = {"persistence": [], "moving_average": [], "seasonal_naive": []}
    for i in range(28, 56):
        target = first + timedelta(days=i)
        keys = [target - timedelta(days=lag) for lag in (0, 1, 2, 3, 7)]
        missing = [key.isoformat() for key in keys if key not in samples]
        if missing:
            excluded.append({"date": target.isoformat(), "incomplete_or_absent": missing})
            continue
        actual, y1, y2, y3, y7 = (samples[key] for key in keys)
        guesses = (y1, mean((y1, y2, y3)), y7)
        for name, guess in zip(errors, guesses):
            errors[name].append(actual - guess)
        retained.append(target.isoformat())
    return {
        "status": "exploratory" if len(retained) >= 14 else "insufficient_coverage",
        "unit": "kWh", "days_scored": len(retained),
        "complete_days_in_window": sum(first + timedelta(days=k) in samples for k in range(56)),
        "target_days": 28, "retained_dates": retained, "excluded_dates": excluded,
        "metrics": {
            name: {"mae": mean(map(abs, e)), "rmse": math.sqrt(mean(v * v for v in e))}
            for name, e in errors.items()
        } if len(retained) >= 14 else {},
    }


def prepare(archive, output, first=START, last=LAST):
    days = archive_days(archive, first, last)
    window = choose_window(days, first, last)
    # Avoid overwriting any existing file (including the original archive).
    with output.open("x", encoding="utf-8", newline="") as target:
        writer = csv.writer(target, lineterminator="\n")
        writer.writerow(("date", "kwh"))
        for day in window:
            writer.writerow((day, format(days[day].power_sum / Decimal(60), ".6f")))
    return window, days


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--secondary", action="store_true", help="use the separate full-year coverage search")
    mode.add_argument("--calendar", action="store_true", help="score common eligible dates of the original holdout")
    args = parser.parse_args()
    first, last = (SECONDARY_START, SECONDARY_LAST) if args.secondary else (START, LAST)
    try:
        if args.calendar:
            days = archive_days(args.archive, START, START + timedelta(days=DAYS - 1))
            with args.output.open("x", encoding="utf-8") as target:
                json.dump(compare_calendar(days), target, indent=2, allow_nan=False)
                target.write("\n")
            return
        window, days = prepare(args.archive, args.output, first, last)
    except (OSError, ValueError, BadZipFile, KeyError) as error:
        parser.exit(2, f"EnergyLab UCI: {error}\n")
    print(f"{window[0]} a {window[-1]}: {len(window)} dias e "
          f"{sum(days[d].valid for d in window)} minutos válidos. CSV em {args.output}")


if __name__ == "__main__":
    main()
