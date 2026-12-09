"""Census Place (city/village) layer from the PL 94-171 block geographic header.

For each block we know its population, its 2020 VTD and its Census Place. From that:
  * each VTD gets the incorporated place holding a majority of its residents (or "");
    ensemble.py merges a protected place's VTDs into one unit so ReCom can never split it;
  * each enacted plan's place splits are measured at BLOCK level (block internal points
    joined to the district polygons), which is more exact than the VTD approximation.

Places follow the rule from the professor's notes: an incorporated city or village is
protected when its population is at most `protect_max_frac` (40%) of a full district.
CDPs (census-designated places) are not municipalities and are never protected.
"""

from __future__ import annotations

import io
import zipfile
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd

# Field positions in the 2020 PL 94-171 geographic header (pipe-delimited).
F_SUMLEV, F_STATE, F_COUNTY, F_PLACE, F_PLACECC = 2, 12, 14, 29, 30
F_VTD, F_NAME, F_POP, F_LAT, F_LON = 77, 87, 90, 92, 93


def read_pl_geo(path: Path) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Return (blocks, places) from a PL 94-171 state zip."""
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if n.endswith("geo2020.pl"))
        blocks, places = [], []
        with z.open(name) as fh:
            for raw in io.TextIOWrapper(fh, encoding="latin-1"):
                f = raw.rstrip("\n").split("|")
                if f[F_SUMLEV] == "750":
                    blocks.append((f[F_STATE] + f[F_COUNTY] + f[F_VTD], f[F_STATE] + f[F_PLACE], f[F_PLACECC],
                                   int(f[F_POP]), float(f[F_LAT]), float(f[F_LON])))
                elif f[F_SUMLEV] == "160":
                    places.append((f[F_STATE] + f[F_PLACE], f[F_NAME], f[F_PLACECC], int(f[F_POP])))
    b = pd.DataFrame(blocks, columns=["vtd", "place", "cc", "pop", "lat", "lon"])
    p = pd.DataFrame(places, columns=["place", "name", "cc", "pop"]).drop_duplicates("place").set_index("place")
    p["incorporated"] = p["cc"].str.startswith("C")
    return b, p


def build_place_layer(cfg: dict, vtds: gpd.GeoDataFrame, plan_gdfs: dict, pl_path: Path) -> dict:
    """Adds vtds['place'] in place; returns a JSON-able summary."""
    blocks, places = read_pl_geo(pl_path)
    ideal = vtds["pop"].sum() / cfg["n_districts"]
    rules = cfg.get("census_places", {})
    max_frac = rules.get("protect_max_frac", 0.4)
    watch = rules.get("watch", [])

    inc = blocks["place"].map(places["incorporated"]).fillna(False).astype(bool)
    b_inc = blocks[inc & (blocks["pop"] > 0)]
    by = b_inc.groupby(["vtd", "place"])["pop"].sum().reset_index()
    vtd_pop = blocks.groupby("vtd")["pop"].sum()
    by["share"] = by["pop"] / by["vtd"].map(vtd_pop)
    major = by[by["share"] > 0.5].set_index("vtd")["place"]
    vtds["place"] = vtds["GEOID20"].map(major).fillna("")

    # How much of each place's population its majority-VTDs capture.
    captured = vtds[vtds["place"] != ""].groupby("place")["pop"].sum()

    # Block-level district assignment for each enacted plan.
    pts = gpd.GeoDataFrame(blocks[["place", "pop"]],
                           geometry=gpd.points_from_xy(blocks["lon"], blocks["lat"]), crs="EPSG:4269").to_crs(cfg["crs"])
    plan_splits = {}
    for pid, pg in plan_gdfs.items():
        j = gpd.sjoin(pts[pts["pop"] > 0], pg[["district", "geometry"]], predicate="within", how="left")
        j = j[~j.index.duplicated()]
        j = j[j["place"].map(places["incorporated"]).fillna(False).astype(bool)]
        tab = j.groupby(["place", "district"])["pop"].sum().reset_index()
        out = []
        for pl, sub in tab.groupby("place"):
            sub = sub[sub["pop"] > 0].sort_values("pop", ascending=False)
            if len(sub) > 1 or pl in watch:
                info = places.loc[pl]
                out.append({
                    "place": pl, "name": info["name"], "pop": int(info["pop"]),
                    "frac_of_district": float(info["pop"] / ideal),
                    "protected_by_rule": bool(info["pop"] <= max_frac * ideal),
                    "pieces": {str(r.district): int(r.pop) for r in sub.itertuples()},
                })
        out.sort(key=lambda x: -x["pop"])
        plan_splits[pid] = out

    def place_info(pl):
        info = places.loc[pl]
        return {"place": pl, "name": info["name"], "pop": int(info["pop"]),
                "frac_of_district": float(info["pop"] / ideal),
                "protected_by_rule": bool(info["incorporated"] and info["pop"] <= max_frac * ideal),
                "vtd_pop_captured": float(captured.get(pl, 0) / info["pop"]) if info["pop"] else 0.0}

    incorporated = places[places["incorporated"] & (places["pop"] > 0)]
    protected = incorporated[incorporated["pop"] <= max_frac * ideal]
    return {
        "protect_max_frac": max_frac,
        "n_incorporated": int(len(incorporated)),
        "n_protected_by_rule": int(len(protected)),
        "largest": [place_info(pl) for pl in incorporated.sort_values("pop", ascending=False).index[:12]],
        "watch": [place_info(pl) for pl in watch if pl in places.index],
        "plan_splits": plan_splits,
        # For ensemble.py: every incorporated place with its population.
        "all": {pl: {"name": r["name"], "pop": int(r["pop"])} for pl, r in incorporated.iterrows()},
    }
