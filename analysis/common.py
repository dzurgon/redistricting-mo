"""Shared config loading and partisan metrics, used by build_state.py and ensemble.py."""

from __future__ import annotations

import json
import tomllib
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
STATES_DIR = ROOT / "states"
RAW_DIR = ROOT / "raw"
BUILD_DIR = ROOT / "build"
PUBLIC_DATA = REPO / "public" / "data"


def load_config(state: str) -> dict:
    path = STATES_DIR / f"{state.lower()}.toml"
    if not path.exists():
        raise SystemExit(f"No config for state '{state}' at {path}")
    with open(path, "rb") as f:
        return tomllib.load(f)


def write_json(path: Path, obj, *, compact: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as f:
        if compact:
            json.dump(obj, f, separators=(",", ":"), allow_nan=False)
        else:
            json.dump(obj, f, indent=2, allow_nan=False)


# --------------------------------------------------------------------------
# Partisan metrics. All take arrays of per-district Democratic and Republican
# vote totals. Sign convention throughout: POSITIVE = advantage to Republicans.
# --------------------------------------------------------------------------

def dem_shares(dem: np.ndarray, rep: np.ndarray) -> np.ndarray:
    return dem / (dem + rep)


def seats(dem: np.ndarray, rep: np.ndarray) -> int:
    """Democratic seats won."""
    return int(np.sum(dem > rep))


def efficiency_gap(dem: np.ndarray, rep: np.ndarray) -> float:
    """(Dem wasted - Rep wasted) / total votes. Positive favors Republicans."""
    total = dem + rep
    need = total / 2.0
    dem_wasted = np.where(dem > rep, dem - need, dem)
    rep_wasted = np.where(rep > dem, rep - need, rep)
    return float((dem_wasted.sum() - rep_wasted.sum()) / total.sum())


def mean_median(dem: np.ndarray, rep: np.ndarray) -> float:
    """Mean minus median district Dem share. Positive favors Republicans."""
    s = dem_shares(dem, rep)
    return float(np.mean(s) - np.median(s))


def partisan_bias(dem: np.ndarray, rep: np.ndarray) -> float:
    """Dem seat share minus 50% after a uniform swing to a tied statewide vote.
    Reported with sign flipped so positive favors Republicans."""
    s = dem_shares(dem, rep)
    statewide = dem.sum() / (dem.sum() + rep.sum())
    swung = s + (0.5 - statewide)
    dem_seat_share = float(np.mean(swung > 0.5))
    return 0.5 - dem_seat_share


def all_metrics(dem: np.ndarray, rep: np.ndarray) -> dict:
    return {
        "dem_seats": seats(dem, rep),
        "efficiency_gap": efficiency_gap(dem, rep),
        "mean_median": mean_median(dem, rep),
        "partisan_bias": partisan_bias(dem, rep),
        "sorted_shares": sorted(dem_shares(dem, rep).tolist()),
    }
