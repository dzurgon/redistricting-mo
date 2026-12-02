// Outlier analysis: where do the enacted plans fall among a ReCom ensemble
// of neutral, computer-drawn plans?
import * as d3 from "d3";
import type { Ensemble, Hist, StateBundle } from "../data";
import { PLAN_STYLE, el, fmtInt, hideTip, lean, onResize, onThemeChange, pct, pctPhrase, planColor, showTip, signedPct, store } from "../util";

const Q = { min: 0, p1: 1, p5: 2, p25: 3, p50: 4, p75: 5, p95: 6, p99: 7, max: 8 };

function legendRow(data: StateBundle) {
  return el("div", { class: "legend-row" },
    el("span", { class: "legend-item" }, el("span", { class: "swatch box" }), "Ensemble: box = middle 50%, whiskers = 1st–99th percentile"),
    ...data.meta.plans.map((p) => el("span", { class: "legend-item" },
      el("span", { class: `swatch ${p.id === "2025" ? "diamond" : "dot"}`, style: `--c:${planColor(p.id)}` }), p.label)),
  );
}

export function mountEnsemble(root: HTMLElement, data: StateBundle, ens: Ensemble | null) {
  if (!ens) {
    root.replaceChildren(el("div", { class: "placeholder" },
      "The ensemble has not been generated yet. Run analysis/ensemble.py to produce public/data/",
      el("code", {}, `${data.meta.state}/ensemble.json`), "."));
    return;
  }
  const { meta } = data;
  const summary = el("p", { class: "lede-small" });
  const box = el("div", { class: "chart" });
  const hists = el("div", { class: "hist-grid" });
  const seatsFig = el("figure", { class: "hist" });
  const egFig = el("figure", { class: "hist" });
  const mmFig = el("figure", { class: "hist" });
  hists.append(seatsFig, egFig, mmFig);
  const methods = el("p", { class: "small" });
  root.append(summary, legendRow(data), box, hists, methods);

  const draw = () => {
    const e = store.election;
    const E = ens.elections[e];
    const enacted = ens.enacted;
    drawBoxes(box, E, enacted, e, meta.n_districts);
    drawSeats(seatsFig, E.seats, enacted, e, ens.n_plans);
    drawHist(egFig, E.efficiency_gap.hist, "Efficiency gap", (id) => enacted[id].elections[e].efficiency_gap, (v) => `${signedPct(v, 0)}%`,
      "Positive = favors Republicans");
    drawHist(mmFig, E.mean_median.hist, "Mean − median", (id) => enacted[id].elections[e].mean_median, (v) => `${signedPct(v, 0)}`,
      "Positive = favors Republicans");

    const r22 = E.enacted_rank["2022"], r25 = E.enacted_rank["2025"];
    const seats25 = enacted["2025"]?.elections[e].dem_seats;
    const seats22 = enacted["2022"]?.elections[e].dem_seats;
    const share = (k: string) => (E.seats[k] ?? 0) / ens.n_plans;
    summary.innerHTML = r25 && r22 ? `
      Across <b>${fmtInt(ens.n_plans)}</b> computer-drawn plans, Democrats win
      ${Object.keys(E.seats).sort().map((k) => `<b>${k}</b> seat${k === "1" ? "" : "s"} in ${share(k) < 0.001 ? "<0.1%" : pct(share(k), 1)}`).join(", ")} of them.
      The 2022 map's ${seats22} Democratic seat${seats22 === 1 ? "" : "s"} is ${share(String(seats22)) > 0.5 ? "the typical outcome" : "a less common outcome"};
      the 2025 map's ${seats25} occurs in <b>${pct(share(String(seats25)), 1)}</b> of plans.
      The 2025 map's efficiency gap is larger than in ${pctPhrase(r25.efficiency_gap.below)} of the ensemble
      (2022 map: ${pctPhrase(r22.efficiency_gap.below)}).
      ${extremeRank(r25.per_rank, enacted["2025"].elections[e].sorted_shares, meta.n_districts)}` : "";
    methods.textContent = `Ensemble: ${fmtInt(ens.n_plans)} plans from ${ens.n_chains} independent ReCom chains `
      + `(${ens.burn_in} burn-in steps each), districts within ±${(ens.pop_tolerance * 100).toFixed(0)}% of ideal population, `
      + `contiguous, with a county-preservation surcharge of ${ens.county_surcharge}. Generated ${ens.generated.slice(0, 10)}.`;
  };
  onResize(box, draw);
  store.on(draw);
  onThemeChange(draw);
}

/** Sentence about the 2025 map's most extreme district rank relative to the ensemble. */
function extremeRank(per: { below: number; at_or_below: number }[], shares: number[], n: number): string {
  let best = 0, bestScore = -1;
  per.forEach((r, i) => {
    const score = Math.max(r.below, 1 - r.at_or_below);
    if (score > bestScore) { bestScore = score; best = i; }
  });
  const r = per[best];
  const high = r.below >= 1 - r.at_or_below;
  const pos = best === n - 1 ? "most Democratic" : best === 0 ? "most Republican"
    : best >= n / 2 ? `${ordinal(n - best)}-most Democratic` : `${ordinal(best + 1)}-most Republican`;
  const frac = high ? r.below : 1 - r.at_or_below;
  return `Most telling, the 2025 map's ${pos} district (${pct(shares[best])} Democratic) is
    <b>${high ? "more" : "less"} Democratic than in ${frac >= 1 ? "every one" : pctPhrase(frac)}</b> of the computer-drawn plans.`;
}
function ordinal(k: number) {
  return k === 2 ? "second" : k === 3 ? "third" : k === 4 ? "fourth" : `${k}th`;
}

function drawBoxes(node: HTMLElement, E: Ensemble["elections"][string], enacted: Ensemble["enacted"], e: string, n: number) {
  const width = node.clientWidth || 640;
  const height = Math.min(420, Math.max(280, width * 0.55));
  const m = { top: 16, right: 16, bottom: 44, left: 48 };
  const x = d3.scaleBand<number>().domain(d3.range(n)).range([m.left, width - m.right]).padding(0.35);
  const lo = Math.min(0.2, d3.min(E.ranks, (r) => r.q[Q.min])!), hi = Math.max(0.85, d3.max(E.ranks, (r) => r.q[Q.max])!);
  const y = d3.scaleLinear().domain([lo, hi]).nice().range([height - m.bottom, m.top]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height)
    .attr("role", "img").attr("aria-label", "Box plots of sorted district Democratic share across the ensemble, with enacted plans overlaid");

  svg.append("g").attr("class", "grid").selectAll("line").data(y.ticks(6)).join("line")
    .attr("x1", m.left).attr("x2", width - m.right).attr("y1", (d) => y(d)).attr("y2", (d) => y(d));
  svg.append("line").attr("class", "fifty").attr("x1", m.left).attr("x2", width - m.right).attr("y1", y(0.5)).attr("y2", y(0.5));
  svg.append("g").attr("class", "axis").attr("transform", `translate(${m.left},0)`)
    .call(d3.axisLeft(y).ticks(6).tickFormat((d) => `${Math.round(+d * 100)}%`).tickSize(0).tickPadding(8)).call((g) => g.select(".domain").remove());
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - m.bottom})`)
    .call(d3.axisBottom(x).tickFormat((i) => `${i + 1}`).tickSize(0).tickPadding(8)).call((g) => g.select(".domain").remove());
  svg.append("text").attr("class", "axis-text").attr("x", (m.left + width - m.right) / 2).attr("y", height - 8).attr("text-anchor", "middle")
    .text("Districts sorted from most Republican to most Democratic");

  const bw = x.bandwidth();
  const g = svg.append("g").selectAll("g").data(E.ranks).join("g").attr("transform", (_, i) => `translate(${x(i)},0)`);
  g.append("line").attr("class", "whisker").attr("x1", bw / 2).attr("x2", bw / 2).attr("y1", (r) => y(r.q[Q.p1])).attr("y2", (r) => y(r.q[Q.p99]));
  g.append("rect").attr("class", "box").attr("width", bw).attr("rx", 3)
    .attr("y", (r) => y(r.q[Q.p75])).attr("height", (r) => Math.max(1, y(r.q[Q.p25]) - y(r.q[Q.p75])));
  g.append("line").attr("class", "median").attr("x1", 0).attr("x2", bw).attr("y1", (r) => y(r.q[Q.p50])).attr("y2", (r) => y(r.q[Q.p50]));
  g.append("rect").attr("class", "hit").attr("width", bw).attr("y", m.top).attr("height", height - m.top - m.bottom)
    .on("pointermove", (ev, r) => {
      const i = E.ranks.indexOf(r);
      const rows = Object.entries(enacted).map(([id, en]) => {
        const v = en.elections[e].sorted_shares[i];
        const pr = E.enacted_rank[id].per_rank[i];
        return `<div class="tt-row"><span>${PLAN_STYLE[id]?.name ?? id}</span><b>${pct(v)} · ${pct(pr.below, 0)} of plans lower</b></div>`;
      }).join("");
      showTip(ev, `<div class="tt-title">District rank ${i + 1}</div>
        <div class="tt-row"><span>Ensemble median</span><b>${pct(r.q[Q.p50])} (${lean(r.q[Q.p50])})</b></div>
        <div class="tt-row"><span>Middle 50%</span><b>${pct(r.q[Q.p25])} – ${pct(r.q[Q.p75])}</b></div>${rows}`);
    })
    .on("pointerleave", hideTip);

  Object.keys(enacted).forEach((id, k, arr) => {
    const off = (k - (arr.length - 1) / 2) * Math.min(10, bw / 3);
    const sym = d3.symbol().type(PLAN_STYLE[id]?.symbol ?? d3.symbolCircle).size(80);
    svg.append("g").attr("pointer-events", "none").selectAll("path").data(enacted[id].elections[e].sorted_shares).join("path")
      .attr("d", sym).attr("fill", planColor(id)).attr("class", "ring")
      .attr("transform", (v, i) => `translate(${x(i)! + bw / 2 + off},${y(v)})`);
  });
  node.replaceChildren(svg.node()!);
}

function drawSeats(node: HTMLElement, seats: Record<string, number>, enacted: Ensemble["enacted"], e: string, total: number) {
  const width = node.clientWidth || 280, height = 200;
  const m = { top: 28, right: 10, bottom: 34, left: 10 };
  const ks = Object.keys(seats).map(Number);
  const enactedSeats = Object.values(enacted).map((en) => en.elections[e].dem_seats);
  const dom = d3.range(Math.min(...ks, ...enactedSeats), Math.max(...ks, ...enactedSeats) + 1);
  const x = d3.scaleBand<number>().domain(dom).range([m.left, width - m.right]).padding(0.25);
  const y = d3.scaleLinear().domain([0, d3.max(Object.values(seats))!]).range([height - m.bottom, m.top]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height)
    .attr("role", "img").attr("aria-label", "Distribution of Democratic seats across the ensemble");
  svg.append("g").selectAll("path").data(dom).join("path").attr("class", "bar")
    .attr("d", (k) => roundedTop(x(k)!, y(seats[k] ?? 0), x.bandwidth(), y(0) - y(seats[k] ?? 0), 4))
    .on("pointermove", (ev, k) => showTip(ev, `<div class="tt-title">${k} Democratic seat${k === 1 ? "" : "s"}</div><div class="tt-row"><span>Plans</span><b>${fmtInt(seats[k] ?? 0)} (${pct((seats[k] ?? 0) / total)})</b></div>`))
    .on("pointerleave", hideTip);
  svg.append("g").selectAll("text").data(dom).join("text").attr("class", "bar-label")
    .attr("x", (k) => x(k)! + x.bandwidth() / 2).attr("y", (k) => y(seats[k] ?? 0) - 6).attr("text-anchor", "middle")
    .text((k) => (seats[k] ? pct(seats[k] / total, 0) : ""));
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - m.bottom})`)
    .call(d3.axisBottom(x).tickSize(0).tickPadding(6)).call((g) => g.select(".domain").remove());
  // Enacted markers under the axis.
  Object.entries(enacted).forEach(([id, en], k) => {
    const s = en.elections[e].dem_seats;
    svg.append("path").attr("d", d3.symbol().type(PLAN_STYLE[id]?.symbol ?? d3.symbolCircle).size(70))
      .attr("fill", planColor(id)).attr("class", "ring")
      .attr("transform", `translate(${x(s)! + x.bandwidth() / 2 + (k - 0.5) * 14},${height - 8})`);
  });
  node.replaceChildren(el("figcaption", {}, "Democratic seats won"), svg.node()!);
}

function drawHist(node: HTMLElement, h: Hist, title: string, enactedVal: (id: string) => number, fmt: (v: number) => string, note: string) {
  const width = node.clientWidth || 280, height = 200;
  const m = { top: 28, right: 12, bottom: 34, left: 12 };
  const nb = h.counts.length, step = (h.hi - h.lo) / nb;
  const nz = h.counts.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
  const ids = Object.keys(PLAN_STYLE);
  const vals = ids.map(enactedVal);
  const lo = Math.min(h.lo + nz[0] * step, ...vals) - step * 2;
  const hi = Math.max(h.lo + (nz[nz.length - 1] + 1) * step, ...vals) + step * 2;
  const x = d3.scaleLinear().domain([lo, hi]).range([m.left, width - m.right]);
  const y = d3.scaleLinear().domain([0, d3.max(h.counts)!]).range([height - m.bottom, m.top]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height)
    .attr("role", "img").attr("aria-label", `${title} across the ensemble`);
  svg.append("g").selectAll("rect").data(h.counts).join("rect").attr("class", "hist-bar")
    .attr("x", (_, i) => x(h.lo + i * step) + 0.5).attr("width", (_, i) => Math.max(0, x(h.lo + (i + 1) * step) - x(h.lo + i * step) - 1))
    .attr("y", (c) => y(c)).attr("height", (c) => y(0) - y(c));
  svg.append("line").attr("class", "zero").attr("x1", x(0)).attr("x2", x(0)).attr("y1", m.top - 6).attr("y2", height - m.bottom);
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - m.bottom})`)
    .call(d3.axisBottom(x).ticks(5).tickFormat((d) => fmt(+d)).tickSize(0).tickPadding(6)).call((g) => g.select(".domain").remove());
  ids.forEach((id, k) => {
    const v = enactedVal(id);
    svg.append("line").attr("class", "enacted-line").attr("stroke", planColor(id)).attr("x1", x(v)).attr("x2", x(v)).attr("y1", m.top - 4).attr("y2", height - m.bottom);
    svg.append("path").attr("d", d3.symbol().type(PLAN_STYLE[id].symbol).size(70)).attr("fill", planColor(id)).attr("class", "ring")
      .attr("transform", `translate(${x(v)},${m.top - 10 + k * 0})`);
    svg.append("text").attr("class", "axis-text").attr("x", x(v) + (x(v) > width * 0.7 ? -8 : 8)).attr("y", m.top + 6 + k * 14)
      .attr("text-anchor", x(v) > width * 0.7 ? "end" : "start").text(`${PLAN_STYLE[id].name.slice(0, 4)}: ${fmt(v)}`);
  });
  node.replaceChildren(el("figcaption", {}, title, el("span", { class: "help" }, ` · ${note}`)), svg.node()!);
}

function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0) return "";
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
