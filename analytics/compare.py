"""Rolling one-step forecasts with fixed, preselected window."""
import math
from statistics import mean
from baseline import evaluate

def compare(values, holdout, window=3):
    base = evaluate(values, holdout)
    start = len(values)-holdout
    if type(window) is not int or not 1 <= window <= start:
        raise ValueError("Invalid window")
    forecasts = [mean(values[i-window:i]) for i in range(start,len(values))]
    errors = [a-p for a,p in zip(base["actual"],forecasts)]
    return {"persistence": base, "moving_average": {"predicted": forecasts,
        "mae": mean(map(abs,errors)), "rmse": math.sqrt(mean(e*e for e in errors))}}
