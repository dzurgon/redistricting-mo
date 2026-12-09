// Plan-level comparison: headline metric cards, the sorted-district "staircase",
// and the per-district table.
import * as d3 from "d3";
import type { StateBundle } from "../data";
import { PLAN_STYLE, el, hideTip, lean, onResize, onThemeChange, pct, planColor, showTip, signedPct } from "../util";

export function mountMetricCards(root: HTMLElement, data: StateBundle) {
  const { meta, plans } = data;
  const render = () => {
    const e = data.store.election;
    const sw = meta.statewide[e];
    const rows = [
      { key: "seats", label: "Democratic seats", help: `Statewide Dem share: ${pct(sw.share)}, which is ${(sw.share * meta.n_districts).toFixed(1)} of ${meta.n_districts} seats if proportional`,
        fmt: (id: string) => `${plans[id].metrics[e].dem_seats} of ${meta.n_districts}` },
      { key: "eg", label: "Efficiency gap", help: "Difference in wasted votes ÷ total votes. Positive = favors Republicans. ±8% is a commonly cited warning threshold for Congress-size states.",
        fmt: (id: string) => signedPct(plans[id].metrics[e].efficiency_gap) + "%" },
      { key: "mm", label: "Mean − median", help: "Average district Dem share minus the median district's. Positive = median district is redder than average (favors Republicans).",
        fmt: (id: string) => signedPct(plans[id].metrics[e].mean_median) + " pts" },
      { key: "pb", label: "Partisan bias", help: "Shift every district so the statewide vote is 50–50 (uniform swing). How far above 50% of seats would Republicans be?",
        fmt: (id: string) => signedPct(plans[id].metrics[e].partisan_bias) + "% seats" },
      { key: "splits", label: "Counties split", help: "Counties whose population is divided between two or more districts (at precinct resolution).",
        fmt: (id: string) => String(plans[id].county_splits.n_split) },
    ];
    const table = el("table", { class: "metric-table" },
      el("thead", {}, el("tr", {}, el("th", {}, "Metric"), ...meta.plans.map((p) => el("th", { class: "num" }, el("span", { class: "plan-chip", style: `--c:${planColor(p.id)}` }), p.short)))),
      el("tbody", {}, ...rows.map((r) => el("tr", {},
        el("th", { scope: "row" }, r.label, el("div", { class: "help" }, r.help)),
        ...meta.plans.map((p) => el("td", { class: "num big-num" }, r.fmt(p.id))),
      ))),
    );
    root.replaceChildren(table);
  };
  render();
  data.store.on(render);
  onThemeChange(render);
}

/** Sorted district Dem shares ("staircase"): the shape that reveals packing and cracking. */
export function mountStaircase(root: HTMLElement, data: StateBundle) {
  const { meta, plans } = data;
  const fig = el("div", { class: "chart" });
  const legend = el("div", { class: "legend-row" });
  root.append(legend, fig);

  const draw = () => {
    const e = data.store.election;
    const width = fig.clientWidth || 600;
    const height = Math.min(340, Math.max(240, width * 0.5));
    const m = { top: 16, right: 16, bottom: 40, left: 48 };
    const n = meta.n_districts;
    const x = d3.scalePoint<number>().domain(d3.range(n)).range([m.left, width - m.right]).padding(0.5);
    const y = d3.scaleLinear().domain([0.2, 0.85]).range([height - m.bottom, m.top]);
    const svg = d3.create("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height)
      .attr("role", "img").attr("aria-label", "District Democratic vote share, sorted from most Republican to most Democratic, for each plan");

    svg.append("g").attr("class", "grid").selectAll("line").data(y.ticks(6)).join("line")
      .attr("x1", m.left).attr("x2", width - m.right).attr("y1", (d) => y(d)).attr("y2", (d) => y(d));
    svg.append("line").attr("class", "fifty").attr("x1", m.left).attr("x2", width - m.right).attr("y1", y(0.5)).attr("y2", y(0.5));
    svg.append("text").attr("class", "axis-text").attr("x", width - m.right).attr("y", y(0.5) - 6).attr("text-anchor", "end").text("50%: win line");
    svg.append("g").attr("class", "axis").attr("transform", `translate(${m.left},0)`)
      .call(d3.axisLeft(y).ticks(6).tickFormat((d) => `${Math.round(+d * 100)}%`).tickSize(0).tickPadding(8)).call((g) => g.select(".domain").remove());
    svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - m.bottom})`)
      .call(d3.axisBottom(x).tickValues(d3.range(n).filter((i) => n <= 20 || i === 0 || (i + 1) % 5 === 0)).tickFormat((i) => `${i + 1}`).tickSize(0).tickPadding(8)).call((g) => g.select(".domain").remove());
    svg.append("text").attr("class", "axis-text").attr("x", (m.left + width - m.right) / 2).attr("y", height - 6).attr("text-anchor", "middle")
      .text("Districts, sorted from most Republican to most Democratic");

    meta.plans.forEach((p, k) => {
      const s = plans[p.id].metrics[e].sorted_shares;
      const off = (k - (meta.plans.length - 1) / 2) * 7;
      const sym = d3.symbol().type(PLAN_STYLE[p.id]?.symbol ?? d3.symbolCircle).size(90);
      const c = planColor(p.id);
      svg.append("path").attr("class", "series-line").attr("stroke", c)
        .attr("d", d3.line<number>().x((_, i) => x(i)! + off).y((v) => y(v))(s));
      svg.append("g").selectAll("path").data(s).join("path")
        .attr("d", sym).attr("fill", c).attr("class", "ring")
        .attr("transform", (v, i) => `translate(${x(i)! + off},${y(v)})`)
        .on("pointermove", (ev, v) => showTip(ev, `<div class="tt-title">${p.label}</div><div class="tt-row"><span>District rank ${s.indexOf(v) + 1}</span><b>${pct(v)} (${lean(v)})</b></div>`))
        .on("pointerleave", hideTip);
    });
    fig.replaceChildren(svg.node()!);
    legend.replaceChildren(...meta.plans.map((p) => el("span", { class: "legend-item" },
      el("span", { class: `swatch ${p.id === "2025" ? "diamond" : "dot"}`, style: `--c:${planColor(p.id)}` }), p.label)));
  };
  onResize(fig, draw);
  data.store.on(draw);
  onThemeChange(draw);
}

export function mountDistrictTable(root: HTMLElement, data: StateBundle) {
  const { meta, plans } = data;
  const render = () => {
    const e = data.store.election;
    const blocks = meta.plans.map((p) => {
      const P = plans[p.id];
      return el("div", { class: "table-wrap" },
        el("h4", {}, el("span", { class: "plan-chip", style: `--c:${planColor(p.id)}` }), p.label),
        el("table", { class: "data-table" },
          el("thead", {}, el("tr", {}, ...["District", "Dem share", "Lean", "Black VAP", "White VAP", "Hispanic VAP", "Counties", "Polsby–Popper", "Pop. dev."].map((h, i) => el("th", { class: i ? "num" : "" }, h)))),
          el("tbody", {}, ...P.districts.map((d) => {
            const v = d.votes[e];
            return el("tr", { class: v.share > 0.5 ? "row-d" : "" },
              el("td", {}, d.district),
              el("td", { class: "num" }, pct(v.share)),
              el("td", { class: "num" }, lean(v.share)),
              el("td", { class: "num" }, pct(d.vap_share.black)),
              el("td", { class: "num" }, pct(d.vap_share.white)),
              el("td", { class: "num" }, pct(d.vap_share.hisp)),
              el("td", { class: "num" }, String(d.n_counties)),
              el("td", { class: "num" }, d.polsby_popper.toFixed(2)),
              el("td", { class: "num" }, `${d.pop_dev >= 0 ? "+" : "−"}${Math.abs(d.pop_dev * 100).toFixed(2)}%`),
            );
          })),
        ),
      );
    });
    root.replaceChildren(...blocks);
  };
  render();
  data.store.on(render);
  onThemeChange(render);
}
