// Which cities does each enacted map split? Measured at Census-block level.
import type { PlaceSplit, StateBundle } from "../data";
import { el, fmtInt, pct, planColor } from "../util";

function piecesText(p: PlaceSplit | undefined): string {
  if (!p) return "whole";
  const v = Object.values(p.pieces).sort((a, b) => b - a);
  const tot = v.reduce((a, b) => a + b, 0);
  if (v.length === 1) return "whole";
  return `${v.length} districts: ${v.map((x) => (x / tot < 0.005 ? "<1%" : pct(x / tot, 0))).join(" / ")}`;
}

export function mountCitySplits(root: HTMLElement, data: StateBundle, maxRows = 12) {
  const { meta, plans } = data;
  const cp = meta.census_places;
  if (!cp) return;
  const ids = meta.plans.map((p) => p.id);
  const byPlan = Object.fromEntries(ids.map((id) => [id, new Map(plans[id].place_splits.map((s) => [s.place, s]))]));

  // Watched cities first, then the biggest protected cities split by any plan.
  const rows = new Map<string, { name: string; pop: number; frac: number; prot: boolean }>();
  for (const w of cp.watch) rows.set(w.place, { name: w.name, pop: w.pop, frac: w.frac_of_district, prot: w.protected_by_rule });
  const split = ids.flatMap((id) => plans[id].place_splits.filter((s) => Object.keys(s.pieces).length > 1));
  split.sort((a, b) => b.pop - a.pop);
  for (const s of split) {
    if (rows.size >= maxRows) break;
    if (!rows.has(s.place)) rows.set(s.place, { name: s.name, pop: s.pop, frac: s.frac_of_district, prot: s.protected_by_rule });
  }

  const tally = ids.map((id) => {
    const prot = plans[id].place_splits.filter((s) => s.protected_by_rule && Object.keys(s.pieces).length > 1);
    const moved = prot.reduce((a, s) => {
      const v = Object.values(s.pieces).sort((x, y) => y - x);
      return a + v.slice(1).reduce((p, q) => p + q, 0);
    }, 0);
    return { id, n: prot.length, moved };
  });

  root.replaceChildren(
    el("div", { class: "stat-row" }, ...tally.map((t) => el("div", { class: "stat" },
      el("div", { class: "stat-label" }, el("span", { class: "plan-chip", style: `--c:${planColor(t.id)}` }),
        meta.plans.find((p) => p.id === t.id)!.label),
      el("div", { class: "stat-value" }, `${t.n}`),
      el("div", { class: "small" }, `protected cities split; ${fmtInt(t.moved)} residents cut off from the rest of their city`),
    ))),
    el("div", { class: "table-wrap" }, el("table", { class: "data-table" },
      el("thead", {}, el("tr", {},
        el("th", {}, "City"), el("th", { class: "num" }, "Population"), el("th", { class: "num" }, "Share of a district"),
        el("th", {}, `Protected (≤${pct(cp.protect_max_frac, 0)})`),
        ...meta.plans.map((p) => el("th", {}, p.label)))),
      el("tbody", {}, ...[...rows.entries()].map(([pl, r]) => el("tr", {},
        el("td", {}, r.name.replace(/ city$| village$/, "")),
        el("td", { class: "num" }, fmtInt(r.pop)),
        el("td", { class: "num" }, pct(r.frac, 0)),
        el("td", {}, r.prot ? "Yes" : "No: too large"),
        ...ids.map((id) => el("td", {}, piecesText(byPlan[id].get(pl)))),
      ))),
    )),
    el("p", { class: "small" }, `Census blocks were assigned to districts by their interior point. ${fmtInt(cp.n_protected_by_rule)} of ${meta.name}'s ${fmtInt(cp.n_incorporated)} incorporated cities and villages have at most ${pct(cp.protect_max_frac, 0)} of a district's population.`),
  );
}
