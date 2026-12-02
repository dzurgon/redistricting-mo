#!/usr/bin/env python3
"""Standalone GerryChain ReCom ensemble -> JSON for the outlier plots.

Needs only analysis/build/<state>/graph.json (made by build_state.py) and the
state config. No geometry libraries required at run time.

Run (long, e.g. on a server inside tmux):

    python ensemble.py run mo --steps 50000 --chains 8 --seed 1

Each chain writes a checkpoint (build/<state>/ensemble/chain_<k>.npz) every
--checkpoint steps, so a run can be interrupted and summarized at any time:

    python ensemble.py summarize mo

which merges all chain checkpoints into public/data/<state>/ensemble.json.
`run` calls `summarize` automatically when it finishes.
"""

from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import os
import random
import sys
import time
from datetime import datetime, timezone
from functools import partial
from pathlib import Path

import numpy as np

from common import BUILD_DIR, PUBLIC_DATA, all_metrics, efficiency_gap, load_config, mean_median, partisan_bias, write_json

QUANTILES = [0, 0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99, 1]
SHARE_BINS = 100          # histogram bins for district Dem shares on [0, 1]
SAMPLE_PLANS = 1000       # thinned raw sorted-share vectors kept for the site


# ------------------------------------------------------------------ graph

def load_graph(state: str):
    from gerrychain import Graph
    import networkx as nx

    path = BUILD_DIR / state / "graph.json"
    if not path.exists():
        raise SystemExit(f"{path} missing; run `python build_state.py {state}` first")
    with open(path) as f:
        data = json.load(f)
    nxg = nx.readwrite.json_graph.adjacency_graph(data)
    return Graph.from_networkx(nxg)


def make_partition(graph, assignment, cfg):
    from gerrychain import Partition
    from gerrychain.updaters import Tally, cut_edges

    updaters = {"population": Tally("pop", alias="population"), "cut_edges": cut_edges}
    for e in cfg["elections"]:
        updaters[f"d_{e['id']}"] = Tally(e["dem"], alias=f"d_{e['id']}")
        updaters[f"r_{e['id']}"] = Tally(e["rep"], alias=f"r_{e['id']}")
    return Partition(graph, assignment, updaters)


def county_splits(partition, graph=None) -> int:
    g = partition.graph
    seen: dict[str, set] = {}
    for node in g.nodes:
        seen.setdefault(g.node_data(node)["countyfp"], set()).add(partition.assignment[node])
    return sum(1 for s in seen.values() if len(s) > 1)


def record(partition, graph, cfg, parts):
    """Per-plan statistics: sorted Dem shares per election, plus scalars."""
    shares, scal = [], []
    for e in cfg["elections"]:
        d = np.array([partition[f"d_{e['id']}"][p] for p in parts], float)
        r = np.array([partition[f"r_{e['id']}"][p] for p in parts], float)
        shares.append(np.sort(d / (d + r)))
        scal.append([np.sum(d > r), efficiency_gap(d, r), mean_median(d, r), partisan_bias(d, r)])
    return (np.array(shares), np.array(scal), len(partition["cut_edges"]), county_splits(partition, graph))


# ------------------------------------------------------------------ chain worker

def run_chain(k: int, state: str, steps: int, seed: int, checkpoint: int, eps: float,
              surcharge: float, burn_in: int, out_dir: str) -> str:
    from gerrychain import MarkovChain
    from gerrychain.accept import always_accept
    from gerrychain.constraints import contiguous, within_percent_of_ideal_population
    from gerrychain.proposals import recom
    from gerrychain.partition import recursive_tree_part

    cfg = load_config(state)
    rng = random.Random(seed * 1000 + k)
    graph = load_graph(state)
    n = cfg["n_districts"]
    total = sum(graph.node_data(v)["pop"] for v in graph.nodes)
    ideal = total / n
    parts = [str(i) for i in range(n)]

    # Independent random seed plan per chain (not the enacted map).
    for attempt in range(20):
        try:
            seed_assign = recursive_tree_part(graph, parts, ideal, "pop", eps * 0.9, rng=rng)
            break
        except Exception as ex:  # tree partitioning can occasionally fail; retry
            print(f"[chain {k}] seed attempt {attempt} failed: {ex}", flush=True)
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

    E = len(cfg["elections"])
    shares = np.zeros((steps, E, n), np.float32)
    scal = np.zeros((steps, E, 4), np.float32)
    cuts = np.zeros(steps, np.int32)
    splits = np.zeros(steps, np.int16)
    out = Path(out_dir) / f"chain_{k}.npz"
    t0 = time.time()
    i = 0

    def save(done: int):
        tmp = out.with_suffix(".tmp.npz")
        np.savez_compressed(tmp, shares=shares[:done], scal=scal[:done], cuts=cuts[:done],
                            splits=splits[:done], steps_target=steps, seed=seed, chain=k,
                            eps=eps, surcharge=surcharge, burn_in=burn_in)
        os.replace(tmp, out)

    for j, part in enumerate(chain):
        if j < burn_in:
            continue
        sh, sc, ce, cs = record(part, graph, cfg, parts)
        shares[i], scal[i], cuts[i], splits[i] = sh, sc, ce, cs
        i += 1
        if i % checkpoint == 0 or i == steps:
            save(i)
            rate = i / (time.time() - t0)
            print(f"[chain {k}] {i}/{steps} steps  ({rate:.1f}/s, eta {(steps - i) / rate / 60:.0f} min)", flush=True)
    save(i)
    return str(out)


# ------------------------------------------------------------------ summarize

def enacted_stats(cfg, graph):
    out = {}
    n = cfg["n_districts"]
    for p in cfg["plans"]:
        col = f"plan_{p['id']}"
        assign = {v: graph.node_data(v)[col] for v in graph.nodes}
        part = make_partition(graph, assign, cfg)
        parts = sorted(set(assign.values()), key=int)
        assert len(parts) == n
        res = {"cut_edges": len(part["cut_edges"]), "county_splits": county_splits(part, graph), "elections": {}}
        for e in cfg["elections"]:
            d = np.array([part[f"d_{e['id']}"][q] for q in parts], float)
            r = np.array([part[f"r_{e['id']}"][q] for q in parts], float)
            res["elections"][e["id"]] = all_metrics(d, r)
        out[p["id"]] = res
    return out


def hist(values, lo, hi, bins):
    counts, edges = np.histogram(values, bins=bins, range=(lo, hi))
    return {"lo": lo, "hi": hi, "counts": counts.tolist()}


def pct_rank(values, x):
    """Share of ensemble plans with value strictly below x, and at-or-below x."""
    v = np.asarray(values)
    return {"below": float(np.mean(v < x - 1e-12)), "at_or_below": float(np.mean(v <= x + 1e-12))}


def summarize(state: str, out_dir: Path | None = None) -> Path:
    cfg = load_config(state)
    out_dir = out_dir or BUILD_DIR / state / "ensemble"
    files = sorted(out_dir.glob("chain_*.npz"))
    files = [f for f in files if ".tmp" not in f.name]
    if not files:
        raise SystemExit(f"no chain checkpoints in {out_dir}")
    loaded = [np.load(f) for f in files]
    shares = np.concatenate([z["shares"] for z in loaded])
    scal = np.concatenate([z["scal"] for z in loaded])
    cuts = np.concatenate([z["cuts"] for z in loaded])
    splits = np.concatenate([z["splits"] for z in loaded])
    N = len(shares)
    n = cfg["n_districts"]
    print(f"summarizing {N} plans from {len(files)} chains")

    graph = load_graph(state)
    enacted = enacted_stats(cfg, graph)

    rng = np.random.default_rng(0)
    sample_idx = np.sort(rng.choice(N, size=min(SAMPLE_PLANS, N), replace=False))

    elections = {}
    for ei, e in enumerate(cfg["elections"]):
        sh = shares[:, ei, :]
        seats = scal[:, ei, 0].astype(int)
        eg, mm, pb = scal[:, ei, 1], scal[:, ei, 2], scal[:, ei, 3]
        res = {
            "ranks": [
                {"q": np.quantile(sh[:, j], QUANTILES).round(4).tolist(),
                 "mean": float(sh[:, j].mean()),
                 "hist": hist(sh[:, j], 0, 1, SHARE_BINS)}
                for j in range(n)
            ],
            "seats": {str(s): int(c) for s, c in zip(*np.unique(seats, return_counts=True))},
            "efficiency_gap": {"q": np.quantile(eg, QUANTILES).round(4).tolist(), "hist": hist(eg, -0.5, 0.5, 100)},
            "mean_median": {"q": np.quantile(mm, QUANTILES).round(4).tolist(), "hist": hist(mm, -0.2, 0.2, 80)},
            "partisan_bias": {"q": np.quantile(pb, QUANTILES).round(4).tolist(),
                              "values": {str(round(float(s), 4)): int(c) for s, c in zip(*np.unique(pb.round(4), return_counts=True))}},
            "sample": sh[sample_idx].round(4).tolist(),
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

    zmeta = loaded[0]
    result = {
        "state": cfg["state"],
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "n_plans": int(N),
        "n_chains": len(files),
        "steps_per_chain": [int(len(z["shares"])) for z in loaded],
        "pop_tolerance": float(zmeta["eps"]),
        "county_surcharge": float(zmeta["surcharge"]),
        "burn_in": int(zmeta["burn_in"]),
        "quantiles": QUANTILES,
        "cut_edges": {"q": np.quantile(cuts, QUANTILES).tolist(), "hist": hist(cuts, int(cuts.min()) - 1, int(cuts.max()) + 1, 60)},
        "county_splits": {str(s): int(c) for s, c in zip(*np.unique(splits, return_counts=True))},
        "enacted": enacted,
        "enacted_rank_compactness": {
            pid: {"cut_edges": pct_rank(cuts, en["cut_edges"]), "county_splits": pct_rank(splits, en["county_splits"])}
            for pid, en in enacted.items()
        },
        "elections": elections,
    }
    dest = PUBLIC_DATA / state / "ensemble.json"
    write_json(dest, result)
    print(f"wrote {dest} ({dest.stat().st_size / 1e6:.2f} MB)")
    return dest


# ------------------------------------------------------------------ cli

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run", help="run ReCom chains, then summarize")
    r.add_argument("state")
    r.add_argument("--steps", type=int, default=10000, help="recorded steps PER chain (after burn-in)")
    r.add_argument("--chains", type=int, default=4, help="independent chains, run in parallel")
    r.add_argument("--workers", type=int, default=None, help="processes (default: min(chains, cpu count))")
    r.add_argument("--seed", type=int, default=0)
    r.add_argument("--checkpoint", type=int, default=1000, help="save every N steps")
    r.add_argument("--burn-in", type=int, default=None, help="override config burn_in")
    r.add_argument("--pop-tolerance", type=float, default=None, help="override config pop_tolerance")
    r.add_argument("--county-surcharge", type=float, default=None, help="override config county_surcharge")
    r.add_argument("--keep-old", action="store_true", help="do not delete existing chain checkpoints")

    s = sub.add_parser("summarize", help="merge checkpoints into public/data/<state>/ensemble.json")
    s.add_argument("state")

    args = ap.parse_args()
    if args.cmd == "summarize":
        summarize(args.state)
        return

    cfg = load_config(args.state)
    ens = cfg.get("ensemble", {})
    eps = args.pop_tolerance if args.pop_tolerance is not None else ens.get("pop_tolerance", 0.01)
    surcharge = args.county_surcharge if args.county_surcharge is not None else ens.get("county_surcharge", 0.0)
    burn_in = args.burn_in if args.burn_in is not None else ens.get("burn_in", 0)
    out_dir = BUILD_DIR / args.state / "ensemble"
    out_dir.mkdir(parents=True, exist_ok=True)
    if not args.keep_old:
        for f in out_dir.glob("chain_*.npz"):
            f.unlink()

    print(f"[{args.state}] {args.chains} chains x {args.steps} steps (+{burn_in} burn-in), "
          f"eps={eps}, county surcharge={surcharge}, seed={args.seed}", flush=True)
    work = partial(run_chain, state=args.state, steps=args.steps, seed=args.seed,
                   checkpoint=args.checkpoint, eps=eps, surcharge=surcharge, burn_in=burn_in,
                   out_dir=str(out_dir))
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
    summarize(args.state, out_dir)


if __name__ == "__main__":
    sys.exit(main())
