"""Chronological holdout evaluation of a persistence forecast."""
import math
import statistics

def evaluate(values, holdout):
    if type(holdout) is not int or not 1 <= holdout < len(values):
        raise ValueError("Invalid holdout")
    if any(not math.isfinite(x) or x < 0 for x in values):
        raise ValueError("Invalid consumption")
    start = len(values)-holdout
    actual = values[start:]
    predicted = values[start-1:-1]
    errors = [a-p for a,p in zip(actual,predicted)]
    return {"mae": statistics.mean(abs(e) for e in errors),
            "rmse": math.sqrt(statistics.mean(e*e for e in errors)),
            "train_mean": statistics.mean(values[:start]),
            "predicted": predicted, "actual": actual}
