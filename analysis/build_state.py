#!/usr/bin/env python3
"""Build all static JSON for one state.

    python build_state.py mo

Downloads raw inputs listed in states/<state>.toml (cached in raw/<state>/),
assigns precincts (2020 VTDs) to each plan's districts, computes district
and plan metrics, builds the Gridlandia-style grid abstractions, and writes:

    public/data/<state>/meta.json        state, plans, elections, places
    public/data/<state>/plans.json       per-district stats + plan metrics
    public/data/<state>/grid.json        equal-population grid abstractions
    public/data/<state>/districts_<plan>.geojson
    public/data/<state>/counties.geojson
    public/data/<state>/vtd.geojson      simplified precincts (for choropleth)
    public/data/<state>/vtd_values.json  per-precinct values, aligned to vtd.geojson
    build/<state>/graph.json             precinct adjacency graph for ensemble.py
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
import zipfile
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from common import BUILD_DIR, PUBLIC_DATA, RAW_DIR, all_metrics, load_config, write_json

WGS84 = "EPSG:4326"
RACE_VAP = {
    "white": "vap_white",
    "black": "vap_black",
    "hisp": "vap_hisp",
    "asian": "vap_asian",
}


# ----------------------------------------------------------------- fetching

def fetch(cfg: dict, url: str, fname: str) -> Path:
    dest = RAW_DIR / cfg["state"] / fname
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"  downloading {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "redistricting-analysis/0.1"})
    with urllib.request.urlopen(req) as r, open(dest, "wb") as f:
        f.write(r.read())
    if dest.suffix == ".zip" and not zipfile.is_zipfile(dest):
        dest.unlink()
        raise SystemExit(f"{url} did not return a zip file (server error?); try again later")
    return dest


def read_vector(path: Path) -> gpd.GeoDataFrame:
    if path.suffix == ".zip":
        return gpd.read_file(f"zip://{path}")
    return gpd.read_file(path)


# ----------------------------------------------------------------- precincts

def load_vtds(cfg: dict) -> gpd.GeoDataFrame:
    src = cfg["sources"]
    table = pd.read_csv(fetch(cfg, src["vtd_table"]["url"], src["vtd_table"]["file"]),
                        dtype={"GEOID20": str, "vtd": str})
    shapes = read_vector(fetch(cfg, src["vtd_shapes"]["url"], src["vtd_shapes"]["file"]))
    shapes = shapes[["GEOID20", "COUNTYFP20", "NAME20", "geometry"]]
    gdf = shapes.merge(table, on="GEOID20", how="left", validate="one_to_one")
    missing = gdf["pop"].isna().sum()
    if missing:
        print(f"  warning: {missing} VTD shapes had no table row; filling with 0")
    num_cols = table.select_dtypes("number").columns
    gdf[num_cols] = gdf[num_cols].fillna(0)
    gdf = gdf.to_crs(cfg["crs"])
    gdf["geometry"] = gdf.geometry.make_valid()
    gdf = gdf.rename(columns={"COUNTYFP20": "countyfp"})
    gdf["county_name"] = gdf["county"].fillna("")
    return gdf.reset_index(drop=True)


def norm_district(v) -> str:
    """'05' -> '5', 5.0 -> '5'."""
    try:
        return str(int(float(v)))
    except (TypeError, ValueError):
        return str(v)


def load_plan(cfg: dict, plan: dict) -> gpd.GeoDataFrame:
    path = fetch(cfg, plan["url"], plan["file"])
    gdf = read_vector(path)
    field = plan["district_field"]
    gdf = gdf[[field, "geometry"]].rename(columns={field: "district"})
    gdf["district"] = gdf["district"].map(norm_district)
    gdf = gdf[gdf["district"].str.isdigit() & (gdf["district"] != "0")]  # drop ZZ/water parts
    gdf = gdf.to_crs(cfg["crs"])
    gdf["geometry"] = gdf.geometry.make_valid()
    gdf = gdf.dissolve("district").reset_index()
    if len(gdf) != cfg["n_districts"]:
        raise SystemExit(f"plan {plan['id']}: expected {cfg['n_districts']} districts, got {len(gdf)}")
    return gdf


def assign_vtds(vtds: gpd.GeoDataFrame, plan_gdf: gpd.GeoDataFrame) -> tuple[pd.Series, float]:
    """Assign each VTD to the district containing most of its area.
    Returns the assignment and the share of population in VTDs that the plan splits."""
    inter = gpd.overlay(
        vtds[["geometry"]].assign(vidx=vtds.index),
        plan_gdf[["district", "geometry"]],
        how="intersection",
        keep_geom_type=True,
    )
    inter["a"] = inter.geometry.area
    inter = inter[inter["a"] > 1.0]
    best = inter.sort_values("a", ascending=False).drop_duplicates("vidx").set_index("vidx")["district"]
    assignment = best.reindex(vtds.index)
    # VTDs that fall in no district (slivers at the state edge): use nearest district.
    if assignment.isna().any():
        miss = assignment[assignment.isna()].index
        cent = vtds.loc[miss].geometry.representative_point()
        near = gpd.sjoin_nearest(gpd.GeoDataFrame(geometry=cent, crs=vtds.crs), plan_gdf[["district", "geometry"]])
        near = near[~near.index.duplicated()]
        assignment.loc[miss] = near["district"]
    tot = inter.groupby("vidx")["a"].transform("sum")
    split = inter[(inter["a"] / tot) < 0.99]["vidx"].unique()
    split_pop = vtds.loc[split, "pop"].sum() / vtds["pop"].sum()
    return assignment.astype(str), float(split_pop)


# ----------------------------------------------------------------- metrics

def polsby_popper(geom) -> float:
    return float(4 * np.pi * geom.area / geom.length**2) if geom.length else 0.0


def reock(geom) -> float:
    circle = shapely.minimum_bounding_circle(geom)
    return float(geom.area / circle.area) if circle.area else 0.0


def district_table(cfg, vtds, plan, plan_gdf) -> list[dict]:
    col = f"plan_{plan['id']}"
    g = vtds.groupby(col)
    ideal = vtds["pop"].sum() / cfg["n_districts"]
    rows = []
    geoms = plan_gdf.set_index("district").geometry
    for d in sorted(vtds[col].unique(), key=int):
        sub = vtds[vtds[col] == d]
        vap = sub["vap"].sum()
        counties = sorted(sub["countyfp"].unique())
        row = {
            "district": d,
            "pop": int(round(sub["pop"].sum())),
            "pop_dev": float(sub["pop"].sum() / ideal - 1),
            "vap": int(round(vap)),
            "vap_share": {k: float(sub[c].sum() / vap) for k, c in RACE_VAP.items()},
            "n_counties": len(counties),
            "polsby_popper": polsby_popper(geoms[d]),
            "reock": reock(geoms[d]),
            "area_km2": float(geoms[d].area / 1e6),
            "votes": {},
        }
        for e in cfg["elections"]:
            dem, rep = float(sub[e["dem"]].sum()), float(sub[e["rep"]].sum())
            row["votes"][e["id"]] = {"dem": round(dem), "rep": round(rep), "share": dem / (dem + rep)}
        rows.append(row)
    return rows


def county_splits(vtds: pd.DataFrame, col: str) -> dict:
    """Counties whose population is divided between districts."""
    out = []
    for c, sub in vtds.groupby("countyfp"):
        by = sub.groupby(col)["pop"].sum()
        by = by[by > 0]
        if len(by) > 1:
            out.append({
                "county": sub["county_name"].iloc[0] or c,
                "fips": c,
                "pieces": {k: int(v) for k, v in by.items()},
            })
    return {"n_split": len(out), "counties": sorted(out, key=lambda x: -sum(x["pieces"].values()))}


def plan_metrics(cfg, vtds, plan) -> dict:
    col = f"plan_{plan['id']}"
    g = vtds.groupby(col)
    out = {}
    for e in cfg["elections"]:
        dem = g[e["dem"]].sum().to_numpy(float)
        rep = g[e["rep"]].sum().to_numpy(float)
        out[e["id"]] = all_metrics(dem, rep)
    return out


# ----------------------------------------------------------------- grid

def build_grid(cfg, vtds: gpd.GeoDataFrame, rows: int, cols: int) -> dict:
    """Gridlandia abstraction: slice the state into `rows` bands of equal population
    (north to south), then each band into `cols` cells of equal population (west to east).
    Every cell holds ~1/(rows*cols) of the population, like Gridlandia's equal voters."""
    pts = vtds.geometry.representative_point()
    df = pd.DataFrame({"x": pts.x, "y": pts.y, "pop": vtds["pop"].to_numpy()})
    total = df["pop"].sum()

    def equal_cuts(order_vals, weights, k):
        order = np.argsort(order_vals, kind="stable")
        cum = np.cumsum(weights[order])
        tot = cum[-1]
        # bin by cumulative population midpoint so each bin is ~tot/k
        bins = np.minimum(((cum - weights[order] / 2) / tot * k).astype(int), k - 1)
        out = np.empty(len(order_vals), dtype=int)
        out[order] = bins
        return out

    row_idx = equal_cuts(-df["y"].to_numpy(), df["pop"].to_numpy(float), rows)
    col_idx = np.zeros(len(df), dtype=int)
    for r in range(rows):
        m = row_idx == r
        col_idx[m] = equal_cuts(df["x"].to_numpy()[m], df["pop"].to_numpy(float)[m], cols)

    v = vtds.assign(_r=row_idx, _c=col_idx)
    cells = []
    for (r, c), sub in v.groupby(["_r", "_c"]):
        cell = {
            "r": int(r), "c": int(c),
            "pop": int(round(sub["pop"].sum())),
            "votes": {},
            "plans": {},
            "counties": sub.groupby("county_name")["pop"].sum().sort_values(ascending=False).head(3).index.tolist(),
        }
        for e in cfg["elections"]:
            cell["votes"][e["id"]] = [round(float(sub[e["dem"]].sum())), round(float(sub[e["rep"]].sum()))]
        for p in cfg["plans"]:
            share = sub.groupby(f"plan_{p['id']}")["pop"].sum()
            share = share[share > 0] / share.sum()
            cell["plans"][p["id"]] = {
                "district": share.idxmax(),
                "mix": {k: round(float(s), 3) for k, s in share.sort_values(ascending=False).items()},
            }
        cells.append(cell)
    return {"rows": rows, "cols": cols, "pop_per_cell": total / (rows * cols), "cells": cells}


# ----------------------------------------------------------------- geo export

def to_geojson(gdf: gpd.GeoDataFrame, path: Path, tolerance_m: float, precision: int = 4) -> None:
    g = gdf.copy()
    g["geometry"] = g.geometry.simplify(tolerance_m, preserve_topology=True)
    g = g.to_crs(WGS84)
    g["geometry"] = shapely.set_precision(g.geometry.values, 10 ** -precision)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.loads(g.to_json(drop_id=True))
    with open(path, "w") as f:
        json.dump(data, f, separators=(",", ":"))
    print(f"  wrote {path.relative_to(path.parents[2])} ({path.stat().st_size/1e6:.2f} MB)")


# ----------------------------------------------------------------- graph

def build_graph(cfg, vtds: gpd.GeoDataFrame, out: Path) -> None:
    from gerrychain import Graph
    import networkx as nx

    cols = ["GEOID20", "pop", "countyfp"] + [f"plan_{p['id']}" for p in cfg["plans"]]
    for e in cfg["elections"]:
        cols += [e["dem"], e["rep"]]
    cols = list(dict.fromkeys(cols))
    g = Graph.from_geodataframe(vtds[cols + ["geometry"]], adjacency="rook", ignore_errors=True)
    nxg = g.to_networkx_graph() if hasattr(g, "to_networkx_graph") else g
    comps = list(nx.connected_components(nxg))
    if len(comps) > 1:
        # Connect islands to their nearest mainland precinct.
        print(f"  graph has {len(comps)} components; linking islands")
        main = max(comps, key=len)
        main_idx = list(main)
        main_gs = gpd.GeoSeries(vtds.geometry.iloc[main_idx].values, index=main_idx, crs=vtds.crs)
        for comp in comps:
            if comp is main:
                continue
            best = None
            for n in comp:
                dists = main_gs.distance(vtds.geometry.iloc[n])
                j = dists.idxmin()
                if best is None or dists[j] < best[2]:
                    best = (n, j, dists[j])
            nxg.add_edge(best[0], int(best[1]))
            if nxg is not g:
                g.add_edge(best[0], int(best[1]))
    data = nx.readwrite.json_graph.adjacency_data(nxg)
    # Drop shapely geometry and heavy attributes not needed by the ensemble.
    keep = set(cols)
    for n in data["nodes"]:
        for k in list(n.keys()):
            if k not in keep and k != "id":
                del n[k]
            elif isinstance(n.get(k), (np.floating, np.integer)):
                n[k] = n[k].item()
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w") as f:
        json.dump(data, f, separators=(",", ":"))
    print(f"  wrote {out} ({nxg.number_of_nodes()} nodes, {nxg.number_of_edges()} edges)")


# ----------------------------------------------------------------- main

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("state", help="state code matching states/<state>.toml, e.g. mo")
    ap.add_argument("--skip-graph", action="store_true")
    args = ap.parse_args()

    cfg = load_config(args.state)
    st = cfg["state"]
    out = PUBLIC_DATA / st
    print(f"[{st}] loading precincts")
    vtds = load_vtds(cfg)

    plan_info = []
    plan_gdfs = {}
    for p in cfg["plans"]:
        print(f"[{st}] plan {p['id']}: assigning precincts")
        pg = load_plan(cfg, p)
        plan_gdfs[p["id"]] = pg
        vtds[f"plan_{p['id']}"], split_pop = assign_vtds(vtds, pg)
        plan_info.append({**{k: p[k] for k in ("id", "label", "short", "description")},
                          "split_precinct_pop_share": split_pop})

    statewide = {}
    for e in cfg["elections"]:
        d, r = vtds[e["dem"]].sum(), vtds[e["rep"]].sum()
        statewide[e["id"]] = {"dem": round(float(d)), "rep": round(float(r)), "share": float(d / (d + r))}

    meta = {
        "state": st,
        "name": cfg["name"],
        "n_districts": cfg["n_districts"],
        "population": int(vtds["pop"].sum()),
        "ideal_pop": float(vtds["pop"].sum() / cfg["n_districts"]),
        "n_precincts": int(len(vtds)),
        "plans": plan_info,
        "elections": [{"id": e["id"], "label": e["label"]} for e in cfg["elections"]],
        "statewide": statewide,
        "places": cfg.get("places", []),
        "grid_sizes": cfg["grid"]["sizes"],
        "bounds": list(vtds.to_crs(WGS84).total_bounds),
    }
    write_json(out / "meta.json", meta, compact=False)

    print(f"[{st}] district + plan metrics")
    plans = {}
    for p in cfg["plans"]:
        plans[p["id"]] = {
            "districts": district_table(cfg, vtds, p, plan_gdfs[p["id"]]),
            "metrics": plan_metrics(cfg, vtds, p),
            "county_splits": county_splits(vtds, f"plan_{p['id']}"),
        }
    write_json(out / "plans.json", plans)

    print(f"[{st}] grids")
    grids = {f"{r}x{c}": build_grid(cfg, vtds, r, c) for r, c in cfg["grid"]["sizes"]}
    write_json(out / "grid.json", grids)

    print(f"[{st}] geometry")
    for pid, pg in plan_gdfs.items():
        to_geojson(pg, out / f"districts_{pid}.geojson", tolerance_m=300)
    counties = vtds[["countyfp", "county_name", "geometry"]].dissolve("countyfp", as_index=False)
    to_geojson(counties, out / "counties.geojson", tolerance_m=400)
    to_geojson(vtds[["geometry"]], out / "vtd.geojson", tolerance_m=250)
    values = {
        "geoid": vtds["GEOID20"].tolist(),
        "pop": vtds["pop"].round().astype(int).tolist(),
        "area_km2": (vtds.geometry.area / 1e6).round(2).tolist(),
        "plans": {p["id"]: vtds[f"plan_{p['id']}"].tolist() for p in cfg["plans"]},
        "share": {e["id"]: [round(float(x), 3) if np.isfinite(x) else None
                            for x in vtds[e["dem"]] / (vtds[e["dem"]] + vtds[e["rep"]])]
                  for e in cfg["elections"]},
    }
    write_json(out / "vtd_values.json", values)

    if not args.skip_graph:
        print(f"[{st}] adjacency graph")
        build_graph(cfg, vtds, BUILD_DIR / st / "graph.json")

    for p in plans:
        m = plans[p]["metrics"]["comp"]
        print(f"  plan {p}: Dem seats (composite) = {m['dem_seats']}, EG = {m['efficiency_gap']:+.3f}, "
              f"county splits = {plans[p]['county_splits']['n_split']}")
    print("done")


if __name__ == "__main__":
    sys.exit(main())
