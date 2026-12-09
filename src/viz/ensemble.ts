// Outlier analysis: where do the enacted plans fall among ReCom ensembles of
// neutral, computer-drawn plans? Supports several ensemble variants (e.g. with and
// without keeping cities whole) and compares them side by side.
import * as d3 from "d3";
import type { Ensemble, Hist, StateBundle } from "../data";
import { PLAN_STYLE, el, fmtInt, hideTip, lean, onResize, onThemeChange, pct, pctPhrase, planColor, segmented, showTip, signedPct } from "../util";

const Q = { min: 0, p1: 1, p5: 2, p25: 3, p50: 4, p75: 5, p95: 6, p99: 7, max: 8 };
const seatWord = (k: number | string) => `${k} seat${String(k) === "1" ? "" : "s"}`;

function legendRow(data: StateBundle, boxes = true) {
  return el("div", { class: "legend-row" },
    boxes
      ? el("span", { class: "legend-item" }, el("span", { class: "swatch box" }), "Neutral plans: box = middle 50%, whiskers = 1st–99th percentile")
      : el("span", { class: "legend-item" }, el("span", { class: "swatch box" }), "Neutral plans (histogram)"),
    ...data.meta.plans.map((p) => el("span", { class: "legend-item" },
      el("span", { class: `swatch ${p.id === "2025" ? "diamond" : "dot"}`, style: `--c:${planColor(p.id)}` }), p.label)),
  );
}

function placeName(data: StateBundle, pl: string) {
  const w = data.meta.census_places?.watch.find((x) => x.place === pl);
  return (w?.name ?? pl).replace(/ city$/, "");
}

export function mountEnsemble(root: HTMLElement, data: StateBundle, ensembles: Ensemble[], defaultVariant?: string) {
  if (!ensembles.length) {
    root.replaceChildren(el("div", { class: "placeholder" },
      "The ensemble has not been generated yet. Run analysis/ensemble.py to produce ",
      el("code", {}, `public/data/${data.meta.state}/ensemble_<variant>.json`), "."));
    return;
  }
  const { meta } = data;
  let current = ensembles.find((e) => e.variant === defaultVariant) ?? ensembles[0];

  const controls = el("div", { class: "controls" });
  if (ensembles.length > 1) {
    controls.append(segmented(ensembles.map((e) => ({ value: e.variant, label: e.label })), current.variant,
      (v) => { current = ensembles.find((e) => e.variant === v)!; draw(); }, "Ensemble rules"));
  }
  const desc = el("p", { class: "small variant-desc" });
  const summary = el("p", { class: "lede-small" });
  const box = el("div", { class: "chart" });
  const hists = el("div", { class: "hist-grid" });
  const seatsFig = el("figure", { class: "hist" });
  const egFig = el("figure", { class: "hist" });
  const mmFig = el("figure", { class: "hist" });
  hists.append(seatsFig, egFig, mmFig);
  const methods = el("p", { class: "small" });
  root.append(controls, desc, summary, legendRow(data), box, hists, methods);

  const draw = () => {
    const ens = current;
    const e = data.store.election in ens.elections ? data.store.election : "comp";
    const E = ens.elections[e];
    const enacted = ens.enacted;
    desc.textContent = ens.description;
    drawBoxes(box, E, enacted, e, meta.n_districts);
    drawSeats(seatsFig, E.seats, enacted, e, ens.n_plans);
    drawHist(egFig, E.efficiency_gap.hist, "Efficiency gap", "Efficiency gap (points; positive favors Republicans)",
      (id) => enacted[id].elections[e].efficiency_gap, (v) => `${signedPct(v, 0)}`);
    drawHist(mmFig, E.mean_median.hist, "Mean − median", "Mean − median district Dem share (points)",
      (id) => enacted[id].elections[e].mean_median, (v) => `${signedPct(v, 0)}`);

    const r22 = E.enacted_rank["2022"], r25 = E.enacted_rank["2025"];
    const seats25 = enacted["2025"]?.elections[e].dem_seats;
    const seats22 = enacted["2022"]?.elections[e].dem_seats;
    const share = (k: string) => (E.seats[k] ?? 0) / ens.n_plans;
    const fmtShare = (k: string) => (share(k) > 0 && share(k) < 0.001 ? "<0.1%" : pct(share(k), 1));
    summary.innerHTML = r25 && r22 ? `
      Across <b>${fmtInt(ens.n_plans)}</b> neutral plans, Democrats win
      ${Object.keys(E.seats).sort((a, b) => +a - +b).map((k) => `<b>${seatWord(k)}</b> in ${fmtShare(k)}`).join(", ")}.
      The 2022 map's ${seatWord(seats22)} ${share(String(seats22)) > 0.5 ? "is the typical outcome" : `happens in ${fmtShare(String(seats22))} of plans`};
      the 2025 map's ${seatWord(seats25)} happens in <b>${fmtShare(String(seats25))}</b>.
      The 2025 map's efficiency gap is larger than in ${pctPhrase(r25.efficiency_gap.below)} of plans
      (2022 map: ${pctPhrase(r22.efficiency_gap.below)}).
      ${extremeRank(r25.per_rank, enacted["2025"].elections[e].sorted_shares, meta.n_districts)}` : "";
    methods.textContent = `${ens.label}: ${fmtInt(ens.n_plans)} plans from ${ens.n_chains} independent ReCom chains `
      + `(${ens.burn_in} burn-in steps each), districts within ±${(ens.pop_tolerance * 100).toFixed(0)}% of ideal population, `
      + `contiguous, county-preservation surcharge ${ens.county_surcharge}`
      + (ens.n_protected_places ? `, ${fmtInt(ens.n_protected_places)} cities and villages kept whole` : "")
      + `. Generated ${ens.generated.slice(0, 10)}.`;
  };
  onResize(box, draw);
  data.store.on(draw);
  onThemeChange(draw);
}

/** Variants side by side: the question "does protecting cities change the verdict?" */
export function mountVariantTable(root: HTMLElement, data: StateBundle, ensembles: Ensemble[], cityPlace?: string) {
  if (ensembles.length < 2) return;
  const render = () => {
    const e = data.store.election;
    const city = cityPlace ? placeName(data, cityPlace) : "";
    const head = ["Ensemble rules", "Plans", "Dem seats (most common)", "Plans with 2025's seat count", "2025 efficiency gap above",
      "2025's most extreme district", ...(cityPlace ? [`${city} kept whole`] : [])];
    const rows = ensembles.map((ens) => {
      const E = ens.elections[e in ens.elections ? e : "comp"];
      const s25 = ens.enacted["2025"].elections[e in ens.elections ? e : "comp"].dem_seats;
      const mode = Object.entries(E.seats).sort((a, b) => b[1] - a[1])[0];
      const r25 = E.enacted_rank["2025"];
      const ext = Math.max(...r25.per_rank.map((r) => Math.max(r.below, 1 - r.at_or_below)));
      const w = cityPlace ? ens.watch?.places[cityPlace] : undefined;
      return el("tr", {},
        el("th", { scope: "row" }, ens.label),
        el("td", { class: "num" }, fmtInt(ens.n_plans)),
        el("td", { class: "num" }, `${seatWord(mode[0])} (${pct(mode[1] / ens.n_plans, 0)})`),
        el("td", { class: "num" }, pct((E.seats[String(s25)] ?? 0) / ens.n_plans, 1)),
        el("td", { class: "num" }, pctPhrase(r25.efficiency_gap.below)),
        el("td", { class: "num" }, `more extreme than ${pctPhrase(ext)}`),
        ...(cityPlace ? [el("td", { class: "num" }, w ? pct(w.kept_whole, 1) : "not tracked")] : []),
      );
    });
    root.replaceChildren(el("div", { class: "table-wrap" }, el("table", { class: "metric-table compare-table" },
      el("thead", {}, el("tr", {}, ...head.map((h, i) => el("th", { class: i ? "num" : "" }, h)))),
      el("tbody", {}, ...rows))));
  };
  render();
  data.store.on(render);
}

/** For each watched city: in each ensemble, what share of the city lands in a single district? */
export function mountCityPanel(root: HTMLElement, data: StateBundle, ensembles: Ensemble[], places: string[]) {
  const withWatch = ensembles.filter((e) => e.watch);
  if (!withWatch.length) return;
  const wrap = el("div", { class: "hist-grid city-grid" });
  root.append(legendRow(data, false), wrap);
  const draw = () => {
    const figs: HTMLElement[] = [];
    for (const pl of places) {
      for (const ens of withWatch) {
        const w = ens.watch!.places[pl];
        if (!w) continue;
        const fig = el("figure", { class: "hist" });
        figs.push(fig);
        wrap.append(fig);
        const name = placeName(data, pl);
        drawHist(fig, w.max_share.hist, `${name} · ${ens.label}`, `Largest share of ${name} in one district`,
          (id) => ens.enacted[id].watch?.[pl]?.max_share ?? NaN, (v) => pct(v, 0), [0, 1.0001]);
        fig.append(el("p", { class: "small" }, `Kept whole in ${pct(w.kept_whole, 1)} of ${fmtInt(ens.watch!.n_plans)} plans.`));
      }
    }
    wrap.replaceChildren(...figs);
  };
  onResize(wrap, draw);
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
    <b>${high ? "more" : "less"} Democratic than in ${frac >= 1 ? "every one" : pctPhrase(frac)}</b> of the neutral plans.`;
}
function ordinal(k: number) {
  return k === 2 ? "second" : k === 3 ? "third" : k === 4 ? "fourth" : k === 5 ? "fifth" : `${k}th`;
}

function drawBoxes(node: HTMLElement, E: Ensemble["elections"][string], enacted: Ensemble["enacted"], e: string, n: number) {
  const width = node.clientWidth || 640;
  const height = Math.min(440, Math.max(300, width * 0.55));
  const m = { top: 16, right: 16, bottom: 48, left: 58 };
  const x = d3.scaleBand<number>().domain(d3.range(n)).range([m.left, width - m.right]).padding(n > 20 ? 0.2 : 0.35);
  const lo = Math.min(0.2, d3.min(E.ranks, (r) => r.q[Q.min])!), hi = Math.max(0.85, d3.max(E.ranks, (r) => r.q[Q.max])!);
  const y = d3.scaleLinear().domain([lo, hi]).nice().range([height - m.bottom, m.top]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height)
    .attr("role", "img").attr("aria-label", "Box plots of sorted district Democratic share across the ensemble, with enacted plans overlaid");

  svg.append("g").attr("class", "grid").selectAll("line").data(y.ticks(6)).join("line")
    .attr("x1", m.left).attr("x2", width - m.right).attr("y1", (d) => y(d)).attr("y2", (d) => y(d));
  svg.append("line").attr("class", "fifty").attr("x1", m.left).attr("x2", width - m.right).attr("y1", y(0.5)).attr("y2", y(0.5));
  svg.append("text").attr("class", "axis-text").attr("x", width - m.right).attr("y", y(0.5) - 6).attr("text-anchor", "end").text("50%: win line");
  svg.append("g").attr("class", "axis").attr("transform", `translate(${m.left},0)`)
    .call(d3.axisLeft(y).ticks(6).tickFormat((d) => `${Math.round(+d * 100)}%`).tickSize(0).tickPadding(8)).call((g) => g.select(".domain").remove());
  svg.append("text").attr("class", "axis-text").attr("transform", `translate(14,${(m.top + height - m.bottom) / 2}) rotate(-90)`)
    .attr("text-anchor", "middle").text("Democratic share of district vote");
  const every = n > 20 ? 5 : 1;
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - m.bottom})`)
    .call(d3.axisBottom(x).tickValues(d3.range(n).filter((i) => (i + 1) % every === 0 || i === 0)).tickFormat((i) => `${i + 1}`).tickSize(0).tickPadding(8))
    .call((g) => g.select(".domain").remove());
  svg.append("text").attr("class", "axis-text").attr("x", (m.left + width - m.right) / 2).attr("y", height - 8).attr("text-anchor", "middle")
    .text("District rank: 1 = most Republican district, " + n + " = most Democratic");

  const bw = x.bandwidth();
  const g = svg.append("g").selectAll("g").data(E.ranks).join("g").attr("transform", (_, i) => `translate(${x(i)},0)`);
  g.append("line").attr("class", "whisker").attr("x1", bw / 2).attr("x2", bw / 2).attr("y1", (r) => y(r.q[Q.p1])).attr("y2", (r) => y(r.q[Q.p99]));
  g.append("rect").attr("class", "box").attr("width", bw).attr("rx", Math.min(3, bw / 4))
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
      showTip(ev, `<div class="tt-title">District rank ${i + 1} of ${n}</div>
        <div class="tt-row"><span>Neutral median</span><b>${pct(r.q[Q.p50])} (${lean(r.q[Q.p50])})</b></div>
        <div class="tt-row"><span>Middle 50%</span><b>${pct(r.q[Q.p25])} – ${pct(r.q[Q.p75])}</b></div>${rows}`);
    })
    .on("pointerleave", hideTip);

  Object.keys(enacted).forEach((id, k, arr) => {
    const off = (k - (arr.length - 1) / 2) * Math.min(10, bw / 3);
    const sym = d3.symbol().type(PLAN_STYLE[id]?.symbol ?? d3.symbolCircle).size(n > 20 ? 40 : 80);
    svg.append("g").attr("pointer-events", "none").selectAll("path").data(enacted[id].elections[e].sorted_shares).join("path")
      .attr("d", sym).attr("fill", planColor(id)).attr("class", "ring")
      .attr("transform", (v, i) => `translate(${x(i)! + bw / 2 + off},${y(v)})`);
  });
  node.replaceChildren(svg.node()!);
}

function drawSeats(node: HTMLElement, seats: Record<string, number>, enacted: Ensemble["enacted"], e: string, total: number) {
  const width = node.clientWidth || 280, height = 220;
  const m = { top: 28, right: 10, bottom: 52, left: 10 };
  const ks = Object.keys(seats).map(Number);
  const enactedSeats = Object.values(enacted).map((en) => en.elections[e].dem_seats);
  const dom = d3.range(Math.min(...ks, ...enactedSeats), Math.max(...ks, ...enactedSeats) + 1);
  const x = d3.scaleBand<number>().domain(dom).range([m.left, width - m.right]).padding(0.25);
  const y = d3.scaleLinear().domain([0, d3.max(Object.values(seats))!]).range([height - m.bottom, m.top]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height)
    .attr("role", "img").attr("aria-label", "Distribution of Democratic seats across the ensemble");
  svg.append("g").selectAll("path").data(dom).join("path").attr("class", "bar")
    .attr("d", (k) => roundedTop(x(k)!, y(seats[k] ?? 0), x.bandwidth(), y(0) - y(seats[k] ?? 0), 4))
    .on("pointermove", (ev, k) => showTip(ev, `<div class="tt-title">${seatWord(k)} for Democrats</div><div class="tt-row"><span>Neutral plans</span><b>${fmtInt(seats[k] ?? 0)} (${pct((seats[k] ?? 0) / total)})</b></div>`))
    .on("pointerleave", hideTip);
  const showLabel = dom.length <= 10;
  svg.append("g").selectAll("text").data(dom).join("text").attr("class", "bar-label")
    .attr("x", (k) => x(k)! + x.bandwidth() / 2).attr("y", (k) => y(seats[k] ?? 0) - 6).attr("text-anchor", "middle")
    .text((k) => (showLabel && seats[k] ? (seats[k] / total < 0.001 ? "<0.1%" : pct(seats[k] / total, 0)) : ""));
  const every = dom.length > 10 ? 2 : 1;
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - m.bottom})`)
    .call(d3.axisBottom(x).tickValues(dom.filter((_, i) => i % every === 0)).tickFormat((k) => (dom.length <= 5 ? seatWord(k) : String(k))).tickSize(0).tickPadding(6))
    .call((g) => g.select(".domain").remove());
  Object.entries(enacted).forEach(([id, en], k) => {
    const s = en.elections[e].dem_seats;
    svg.append("path").attr("d", d3.symbol().type(PLAN_STYLE[id]?.symbol ?? d3.symbolCircle).size(70))
      .attr("fill", planColor(id)).attr("class", "ring")
      .attr("transform", `translate(${x(s)! + x.bandwidth() / 2 + (k - 0.5) * 14},${height - m.bottom + 26})`);
  });
  svg.append("text").attr("class", "axis-text").attr("x", (m.left + width - m.right) / 2).attr("y", height - 4).attr("text-anchor", "middle")
    .text("Democratic seats won (markers: enacted maps)");
  node.replaceChildren(el("figcaption", {}, "Democratic seats won"), svg.node()!);
}

function drawHist(node: HTMLElement, h: Hist, title: string, xTitle: string, enactedVal: (id: string) => number,
  fmt: (v: number) => string, fixed?: [number, number]) {
  const width = node.clientWidth || 280, height = 210;
  const m = { top: 30, right: 12, bottom: 44, left: 12 };
  const nb = h.counts.length, step = (h.hi - h.lo) / nb;
  const nz = h.counts.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
  const ids = Object.keys(PLAN_STYLE);
  const vals = ids.map(enactedVal).filter(Number.isFinite);
  const lo = fixed ? fixed[0] : Math.min(h.lo + nz[0] * step, ...vals) - step * 2;
  const hi = fixed ? fixed[1] : Math.max(h.lo + (nz[nz.length - 1] + 1) * step, ...vals) + step * 2;
  const x = d3.scaleLinear().domain([lo, hi]).range([m.left, width - m.right]);
  const y = d3.scaleLinear().domain([0, d3.max(h.counts)!]).range([height - m.bottom, m.top]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height)
    .attr("role", "img").attr("aria-label", `${title} across the ensemble`);
  svg.append("g").selectAll("rect").data(h.counts).join("rect").attr("class", "hist-bar")
    .attr("x", (_, i) => x(h.lo + i * step) + 0.5).attr("width", (_, i) => Math.max(0, x(h.lo + (i + 1) * step) - x(h.lo + i * step) - 1))
    .attr("y", (c) => y(c)).attr("height", (c) => y(0) - y(c));
  if (!fixed) svg.append("line").attr("class", "zero").attr("x1", x(0)).attr("x2", x(0)).attr("y1", m.top - 6).attr("y2", height - m.bottom);
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - m.bottom})`)
    .call(d3.axisBottom(x).ticks(5).tickFormat((d) => fmt(+d)).tickSize(0).tickPadding(6)).call((g) => g.select(".domain").remove());
  svg.append("text").attr("class", "axis-text").attr("x", (m.left + width - m.right) / 2).attr("y", height - 6).attr("text-anchor", "middle").text(xTitle);
  ids.forEach((id, k) => {
    const v = enactedVal(id);
    if (!Number.isFinite(v)) return;
    const right = x(v) > width * 0.6;
    svg.append("line").attr("class", "enacted-line").attr("stroke", planColor(id)).attr("x1", x(v)).attr("x2", x(v)).attr("y1", m.top - 4).attr("y2", height - m.bottom);
    svg.append("path").attr("d", d3.symbol().type(PLAN_STYLE[id].symbol).size(70)).attr("fill", planColor(id)).attr("class", "ring")
      .attr("transform", `translate(${x(v)},${m.top - 10})`);
    svg.append("text").attr("class", "axis-text tag").attr("x", x(v) + (right ? -8 : 8)).attr("y", m.top + 8 + k * 14)
      .attr("text-anchor", right ? "end" : "start").text(`${PLAN_STYLE[id].name.slice(0, 4)}: ${fmt(v)}`);
  });
  node.replaceChildren(el("figcaption", {}, title), svg.node()!);
}

function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0) return "";
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
