#!/usr/bin/env python3
"""Standalone GerryChain ReCom ensembles -> JSON for the outlier plots.

Needs only analysis/build/<state>/graph.json and places.json (made by build_state.py)
plus the state config. No geometry libraries are needed at run time.

Variants are defined in states/<state>.toml under [ensemble.variants.<id>]:
  county      equal population, contiguity, county surcharge (the original ensemble)
  places      + every incorporated place with pop <= 40% of a district kept whole
  places_kc   + also the extra places listed in protect_extra (e.g. Kansas City)
A protected place is kept whole by merging the precincts it holds a majority of into
a single graph node, which ReCom can never cut.

Run on one or more machines at once; each machine uses its own --tag so chain files
never collide, and every chain's random seed comes from (seed, tag, chain number):

    python ensemble.py run mo --variant places --steps 25000 --chains 8 --tag nuc
    python ensemble.py run mo --variant places --steps 25000 --chains 4 --tag mac --no-summarize

Chains save a checkpoint every --checkpoint steps to
build/<state>/ensemble/<variant>/chain_<tag>-<k>.npz, so a machine can stop at any
time and what it finished still counts. Copy every machine's chain files into one
folder, then merge them:

    python ensemble.py summarize mo --variant places

which writes public/data/<state>/ensemble_<variant>.json and refreshes the index
public/data/<state>/ensembles.json.
"""

from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import os
import random
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from functools import partial
from pathlib import Path

import numpy as np

from common import BUILD_DIR, PUBLIC_DATA, all_metrics, efficiency_gap, load_config, mean_median, partisan_bias, write_json

QUANTILES = [0, 0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99, 1]
SHARE_BINS = 100          # histogram bins for district Dem shares on [0, 1]
SAMPLE_PLANS = 1000       # thinned raw sorted-share vectors kept for the site


# ------------------------------------------------------------------ config

def variant_cfg(cfg: dict, variant: str) -> dict:
    ens = cfg.get("ensemble", {})
    variants = ens.get("variants", {"county": {"label": "Counties only"}})
    if variant not in variants:
        raise SystemExit(f"unknown variant '{variant}'; config has: {', '.join(variants)}")
    v = dict(variants[variant])
    v.setdefault("label", variant)
    v.setdefault("description", "")
    v.setdefault("protect_places", False)
    v.setdefault("protect_extra", [])
    v.setdefault("pop_tolerance", ens.get("pop_tolerance", 0.01))
    v.setdefault("county_surcharge", ens.get("county_surcharge", 0.0))
    v.setdefault("burn_in", ens.get("burn_in", 0))
    return v


def watch_places(cfg: dict) -> list[str]:
    return list(cfg.get("census_places", {}).get("watch", []))


# ------------------------------------------------------------------ graph

def load_nx(state: str):
    import networkx as nx

    path = BUILD_DIR / state / "graph.json"
    if not path.exists():
        raise SystemExit(f"{path} missing; run `python build_state.py {state}` first")
    with open(path) as f:
        return nx.readwrite.json_graph.adjacency_graph(json.load(f))


def protected_set(cfg: dict, v: dict, state: str) -> set[str]:
    if not v["protect_places"] and not v["protect_extra"]:
        return set()
    path = BUILD_DIR / state / "places.json"
    if not path.exists():
        raise SystemExit(f"{path} missing; add [sources.pl94] to the config and rerun build_state.py")
    with open(path) as f:
        places = json.load(f)
    nxg = load_nx(state)
    ideal = sum(d["pop"] for _, d in nxg.nodes(data=True)) / cfg["n_districts"]
    frac = places["protect_max_frac"]
    out = set()
    if v["protect_places"]:
        out |= {pl for pl, info in places["all"].items() if info["pop"] <= frac * ideal}
    out |= set(v["protect_extra"])
    return out


def contract(nxg, protect: set[str], cfg: dict):
    """Merge each protected place's precincts into one node. Numeric attributes are
    summed; categorical ones (county, enacted plans) take the population majority."""
    import networkx as nx

    unit = {}
    for n, d in nxg.nodes(data=True):
        pl = d.get("place", "")
        unit[n] = f"P{pl}" if pl in protect else n
    if not protect:
        return nxg, unit
    numeric = ["pop"] + [c for e in cfg["elections"] for c in (e["dem"], e["rep"])]
    cats = ["countyfp"] + [f"plan_{p['id']}" for p in cfg["plans"]]
    members = defaultdict(list)
    for n, u in unit.items():
        members[u].append(n)
    G = nx.Graph()
    for u, ns in members.items():
        if len(ns) == 1 and u == ns[0]:
            G.add_node(u, **nxg.nodes[u])
            continue
        attrs = {c: float(sum(nxg.nodes[n][c] for n in ns)) for c in numeric}
        for c in cats:
            w = defaultdict(float)
            for n in ns:
                w[nxg.nodes[n][c]] += nxg.nodes[n]["pop"]
            attrs[c] = max(w, key=w.get)
        attrs["place"] = nxg.nodes[ns[0]]["place"]
        attrs["GEOID20"] = u
        G.add_node(u, **attrs)
    for a, b in nxg.edges():
        ua, ub = unit[a], unit[b]
        if ua != ub:
            G.add_edge(ua, ub)
    return G, unit


def to_gc(nxg):
    from gerrychain import Graph
    import networkx as nx

    # Relabel to consecutive ints so GerryChain's internal ids are simple.
    nxg = nx.convert_node_labels_to_integers(nxg, label_attribute="orig")
    return Graph.from_networkx(nxg)


def make_partition(graph, assignment, cfg):
    from gerrychain import Partition
    from gerrychain.updaters import Tally, cut_edges

    updaters = {"population": Tally("pop", alias="population"), "cut_edges": cut_edges}
    for e in cfg["elections"]:
        updaters[f"d_{e['id']}"] = Tally(e["dem"], alias=f"d_{e['id']}")
        updaters[f"r_{e['id']}"] = Tally(e["rep"], alias=f"r_{e['id']}")
    return Partition(graph, assignment, updaters)


def county_splits(partition) -> int:
    g = partition.graph
    seen: dict[str, set] = {}
    for node in g.nodes:
        seen.setdefault(g.node_data(node)["countyfp"], set()).add(partition.assignment[node])
    return sum(1 for s in seen.values() if len(s) > 1)


class Watcher:
    """Tracks, for each watched place, how many districts touch it and the largest
    share of its population inside one district (1.0 = kept whole)."""

    def __init__(self, graph, places: list[str]):
        self.places = places
        self.nodes = []
        for pl in places:
            ns = [v for v in graph.nodes if graph.node_data(v).get("place") == pl]
            pops = np.array([graph.node_data(v)["pop"] for v in ns], float)
            self.nodes.append((ns, pops))

    def __call__(self, partition):
        out = np.zeros((len(self.places), 2), np.float32)
        for i, (ns, pops) in enumerate(self.nodes):
            if not ns:
                continue
            by = defaultdict(float)
            for v, p in zip(ns, pops):
                by[partition.assignment[v]] += p
            vals = [x for x in by.values() if x > 0]
            out[i] = (len(vals), max(vals) / sum(vals))
        return out


def record(partition, cfg, parts, watcher):
    shares, scal = [], []
    for e in cfg["elections"]:
        d = np.array([partition[f"d_{e['id']}"][p] for p in parts], float)
        r = np.array([partition[f"r_{e['id']}"][p] for p in parts], float)
        shares.append(np.sort(d / (d + r)))
        scal.append([np.sum(d > r), efficiency_gap(d, r), mean_median(d, r), partisan_bias(d, r)])
    return np.array(shares), np.array(scal), len(partition["cut_edges"]), county_splits(partition), watcher(partition)


# ------------------------------------------------------------------ chain worker

def run_chain(k: int, state: str, variant: str, tag: str, steps: int, seed: int, checkpoint: int, out_dir: str) -> str:
    from gerrychain import MarkovChain
    from gerrychain.accept import always_accept
    from gerrychain.constraints import contiguous, within_percent_of_ideal_population
    from gerrychain.partition import recursive_tree_part
    from gerrychain.proposals import recom

    cfg = load_config(state)
    v = variant_cfg(cfg, variant)
    eps, surcharge, burn_in = v["pop_tolerance"], v["county_surcharge"], v["burn_in"]
    rng = random.Random(f"{seed}-{variant}-{tag}-{k}")
    protect = protected_set(cfg, v, state)
    nxg, _ = contract(load_nx(state), protect, cfg)
    graph = to_gc(nxg)
    n = cfg["n_districts"]
    ideal = sum(graph.node_data(x)["pop"] for x in graph.nodes) / n
    parts = [str(i) for i in range(n)]
    watcher = Watcher(graph, watch_places(cfg))
    print(f"[{tag}-{k}] {variant}: {len(graph.nodes)} units ({len(protect)} protected places)", flush=True)

    for attempt in range(50):
        try:
            seed_assign = recursive_tree_part(graph, parts, ideal, "pop", eps * 0.9, rng=rng)
            break
        except Exception as ex:  # tree partitioning can fail with big merged units; retry
            print(f"[{tag}-{k}] seed attempt {attempt} failed: {ex}", flush=True)
    else:
        raise RuntimeError("could not draw a seed plan")
    init = make_partition(graph, seed_assign, cfg)

    proposal = partial(recom, pop_col="pop", pop_target=ideal, epsilon=eps, node_repeats=2,
                       region_surcharge={"countyfp": surcharge} if surcharge > 0 else None)
    chain = MarkovChain(
        proposal_fn=proposal,
        constraints=[contiguous, within_percent_of_ideal_population(init, eps)],
        acceptance_fn=always_accept,
        initial_partition=init,
        total_steps=steps + burn_in,
        rng=rng,
    )

    E, W = len(cfg["elections"]), len(watcher.places)
    shares = np.zeros((steps, E, n), np.float32)
    scal = np.zeros((steps, E, 4), np.float32)
    cuts = np.zeros(steps, np.int32)
    splits = np.zeros(steps, np.int16)
    watch = np.zeros((steps, W, 2), np.float32)
    out = Path(out_dir) / f"chain_{tag}-{k}.npz"
    t0 = time.time()
    i = 0

    def save(done: int):
        tmp = out.with_name(out.stem + ".tmp.npz")
        np.savez_compressed(tmp, shares=shares[:done], scal=scal[:done], cuts=cuts[:done], splits=splits[:done],
                            watch=watch[:done], watch_places=np.array(watcher.places), steps_target=steps,
                            seed=seed, chain=k, tag=tag, variant=variant, eps=eps, surcharge=surcharge,
                            burn_in=burn_in, n_units=len(graph.nodes), n_protected=len(protect))
        os.replace(tmp, out)

    for j, part in enumerate(chain):
        if j < burn_in:
            continue
        shares[i], scal[i], cuts[i], splits[i], watch[i] = record(part, cfg, parts, watcher)
        i += 1
        if i % checkpoint == 0 or i == steps:
            save(i)
            rate = i / (time.time() - t0)
            print(f"[{tag}-{k}] {variant} {i}/{steps} steps  ({rate:.1f}/s, eta {(steps - i) / rate / 60:.0f} min)", flush=True)
    save(i)
    return str(out)


# ------------------------------------------------------------------ summarize

def enacted_stats(cfg, state):
    """Enacted plans on the full precinct graph (independent of variant)."""
    graph = to_gc(load_nx(state))
    watcher = Watcher(graph, watch_places(cfg))
    out = {}
    for p in cfg["plans"]:
        col = f"plan_{p['id']}"
        assign = {x: graph.node_data(x)[col] for x in graph.nodes}
        part = make_partition(graph, assign, cfg)
        parts = sorted(set(assign.values()), key=int)
        assert len(parts) == cfg["n_districts"]
        w = watcher(part)
        res = {"cut_edges": len(part["cut_edges"]), "county_splits": county_splits(part),
               "watch": {pl: {"n_districts": int(w[i, 0]), "max_share": float(w[i, 1])} for i, pl in enumerate(watcher.places)},
               "elections": {}}
        for e in cfg["elections"]:
            d = np.array([part[f"d_{e['id']}"][q] for q in parts], float)
            r = np.array([part[f"r_{e['id']}"][q] for q in parts], float)
            res["elections"][e["id"]] = all_metrics(d, r)
        out[p["id"]] = res
    return out


def hist(values, lo, hi, bins):
    counts, _ = np.histogram(values, bins=bins, range=(lo, hi))
    return {"lo": lo, "hi": hi, "counts": counts.tolist()}


def pct_rank(values, x):
    """Share of ensemble plans with value strictly below x, and at-or-below x."""
    v = np.asarray(values)
    return {"below": float(np.mean(v < x - 1e-12)), "at_or_below": float(np.mean(v <= x + 1e-12))}


def chain_dir(state: str, variant: str) -> Path:
    return BUILD_DIR / state / "ensemble" / variant


def summarize(state: str, variant: str) -> Path:
    cfg = load_config(state)
    v = variant_cfg(cfg, variant)
    d = chain_dir(state, variant)
    files = sorted(f for f in d.glob("chain_*.npz") if ".tmp" not in f.name)
    if not files:
        raise SystemExit(f"no chain checkpoints in {d}")
    loaded = [np.load(f) for f in files]
    loaded = [z for z in loaded if len(z["shares"])]
    shares = np.concatenate([z["shares"] for z in loaded])
    scal = np.concatenate([z["scal"] for z in loaded])
    cuts = np.concatenate([z["cuts"] for z in loaded])
    splits = np.concatenate([z["splits"] for z in loaded])
    N, n = len(shares), cfg["n_districts"]
    print(f"[{state}/{variant}] summarizing {N} plans from {len(loaded)} chains")

    enacted = enacted_stats(cfg, state)
    rng = np.random.default_rng(0)
    sample_idx = np.sort(rng.choice(N, size=min(SAMPLE_PLANS, N), replace=False))

    elections = {}
    for ei, e in enumerate(cfg["elections"]):
        sh = shares[:, ei, :]
        seats = scal[:, ei, 0].astype(int)
        eg, mm, pb = scal[:, ei, 1], scal[:, ei, 2], scal[:, ei, 3]
        res = {
            "ranks": [{"q": np.quantile(sh[:, j], QUANTILES).round(4).tolist(), "mean": float(sh[:, j].mean())}
                      for j in range(n)],
            "seats": {str(s): int(c) for s, c in zip(*np.unique(seats, return_counts=True))},
            "efficiency_gap": {"q": np.quantile(eg, QUANTILES).round(4).tolist(), "hist": hist(eg, -0.5, 0.5, 100)},
            "mean_median": {"q": np.quantile(mm, QUANTILES).round(4).tolist(), "hist": hist(mm, -0.2, 0.2, 80)},
            "partisan_bias": {"q": np.quantile(pb, QUANTILES).round(4).tolist()},
            "sample": sh[sample_idx].round(4).tolist() if n <= 12 else [],
            "enacted_rank": {},
        }
        for pid, en in enacted.items():
            m = en["elections"][e["id"]]
            res["enacted_rank"][pid] = {
                "dem_seats": pct_rank(seats, m["dem_seats"]),
                "efficiency_gap": pct_rank(eg, m["efficiency_gap"]),
                "mean_median": pct_rank(mm, m["mean_median"]),
                "partisan_bias": pct_rank(pb, m["partisan_bias"]),
                "per_rank": [pct_rank(sh[:, j], m["sorted_shares"][j]) for j in range(n)],
            }
        elections[e["id"]] = res

    # Watched places: only chains that recorded them (older runs did not).
    watch = None
    wl = [z for z in loaded if "watch" in z.files and z["watch"].shape[1] > 0]
    if wl:
        W = np.concatenate([z["watch"] for z in wl])
        names = [str(x) for x in wl[0]["watch_places"]]
        watch = {"n_plans": int(len(W)), "places": {}}
        for i, pl in enumerate(names):
            nd = W[:, i, 0].astype(int)
            ms = W[:, i, 1]
            watch["places"][pl] = {
                "n_districts": {str(a): int(b) for a, b in zip(*np.unique(nd, return_counts=True))},
                "max_share": {"q": np.quantile(ms, QUANTILES).round(4).tolist(), "hist": hist(ms, 0, 1.0001, 50)},
                "kept_whole": float(np.mean(nd == 1)),
                "enacted_rank": {pid: {"max_share": pct_rank(ms, en["watch"][pl]["max_share"])}
                                 for pid, en in enacted.items() if pl in en["watch"]},
            }

    z0 = loaded[0]
    result = {
        "state": cfg["state"],
        "variant": variant,
        "label": v["label"],
        "description": v["description"],
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "n_plans": int(N),
        "n_chains": len(loaded),
        "chains": [{"file": f.name, "steps": int(len(z["shares"]))} for f, z in zip(files, loaded)],
        "pop_tolerance": float(z0["eps"]),
        "county_surcharge": float(z0["surcharge"]),
        "burn_in": int(z0["burn_in"]),
        "n_protected_places": int(z0["n_protected"]) if "n_protected" in z0.files else 0,
        "quantiles": QUANTILES,
        "cut_edges": {"q": np.quantile(cuts, QUANTILES).tolist()},
        "county_splits": {str(s): int(c) for s, c in zip(*np.unique(splits, return_counts=True))},
        "watch": watch,
        "enacted": enacted,
        "elections": elections,
    }
    dest = PUBLIC_DATA / state / f"ensemble_{variant}.json"
    write_json(dest, result)
    print(f"wrote {dest} ({dest.stat().st_size / 1e6:.2f} MB)")
    write_index(state)
    return dest


def write_index(state: str) -> None:
    cfg = load_config(state)
    idx = []
    for vid in cfg.get("ensemble", {}).get("variants", {"county": {}}):
        f = PUBLIC_DATA / state / f"ensemble_{vid}.json"
        if f.exists():
            with open(f) as fh:
                head = json.load(fh)
            v = variant_cfg(cfg, vid)
            idx.append({"id": vid, "label": v["label"], "description": v["description"],
                        "n_plans": head["n_plans"], "file": f.name})
    write_json(PUBLIC_DATA / state / "ensembles.json", idx, compact=False)


# ------------------------------------------------------------------ cli

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run", help="run ReCom chains (then summarize unless --no-summarize)")
    r.add_argument("state")
    r.add_argument("--variant", default="county")
    r.add_argument("--steps", type=int, default=10000, help="recorded steps PER chain (after burn-in)")
    r.add_argument("--chains", type=int, default=4, help="independent chains on this machine")
    r.add_argument("--workers", type=int, default=None, help="processes (default: min(chains, cpu count))")
    r.add_argument("--tag", default="local", help="machine tag for chain file names, e.g. nuc or mac")
    r.add_argument("--seed", type=int, default=0)
    r.add_argument("--checkpoint", type=int, default=1000, help="save every N steps")
    r.add_argument("--no-summarize", action="store_true")

    s = sub.add_parser("summarize", help="merge checkpoints into public/data/<state>/ensemble_<variant>.json")
    s.add_argument("state")
    s.add_argument("--variant", default="county")

    args = ap.parse_args()
    if args.cmd == "summarize":
        summarize(args.state, args.variant)
        return

    cfg = load_config(args.state)
    v = variant_cfg(cfg, args.variant)
    out_dir = chain_dir(args.state, args.variant)
    out_dir.mkdir(parents=True, exist_ok=True)
    for f in out_dir.glob(f"chain_{args.tag}-*.npz"):  # only this machine's own earlier files
        f.unlink()

    print(f"[{args.state}/{args.variant}] {args.chains} chains x {args.steps} steps (+{v['burn_in']} burn-in), "
          f"eps={v['pop_tolerance']}, county surcharge={v['county_surcharge']}, tag={args.tag}, seed={args.seed}", flush=True)
    work = partial(run_chain, state=args.state, variant=args.variant, tag=args.tag, steps=args.steps,
                   seed=args.seed, checkpoint=args.checkpoint, out_dir=str(out_dir))
    workers = args.workers or min(args.chains, os.cpu_count() or 1)
    t0 = time.time()
    if workers == 1:
        for k in range(args.chains):
            work(k)
    else:
        with mp.get_context("spawn").Pool(workers) as pool:
            for path in pool.imap_unordered(work, range(args.chains)):
                print(f"finished {path}", flush=True)
    print(f"chains done in {(time.time() - t0) / 60:.1f} min", flush=True)
    if not args.no_summarize:
        summarize(args.state, args.variant)


if __name__ == "__main__":
    sys.exit(main())
