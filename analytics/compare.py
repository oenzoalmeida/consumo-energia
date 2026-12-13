"""Compare three preselected methods on the same chronological holdout."""
import math
from statistics import mean

from .baseline import evaluate


def _scores(actual, predicted):
    errors = [a - p for a, p in zip(actual, predicted)]
    return {
        "predicted": predicted,
        "mae": mean(abs(e) for e in errors),
        "rmse": math.sqrt(mean(e * e for e in errors)),
    }


def compare(values, holdout, window=3, season=None):
    base = evaluate(values, holdout)
    start = len(values) - holdout
    if type(window) is not int or not 1 <= window <= start:
        raise ValueError("window must fit the initial history")
    if season is not None and (type(season) is not int or not 2 <= season <= start):
        raise ValueError("season must fit the initial history and be at least 2")
    forecasts = [mean(values[i - window:i]) for i in range(start, len(values))]
    result = {"persistence": base, "moving_average": _scores(base["actual"], forecasts)}
    if season is not None:
        weekly = [values[i - season] for i in range(start, len(values))]
        result["seasonal_naive"] = _scores(base["actual"], weekly)
    return result
