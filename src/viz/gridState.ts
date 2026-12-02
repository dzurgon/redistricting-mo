// Missouri as Gridlandia: the state folded into a grid of equal-population cells.
// Each cell is ~1/(rows*cols) of all Missourians; each cell is labeled with the
// district that holds most of its people under each plan.
import * as d3 from "d3";
import type { Grid, GridCell, StateBundle } from "../data";
import { el, fmtInt, hideTip, lean, onResize, onThemeChange, partyColor, pct, segmented, showTip, store } from "../util";

export function mountGridState(root: HTMLElement, data: StateBundle) {
  const { meta, grid } = data;
  const sizes = Object.keys(grid);
  let size = sizes.includes("5x5") ? "5x5" : sizes[0];

  const controls = el("div", { class: "controls" });
  controls.append(segmented(
    sizes.map((s) => {
      const g = grid[s];
      return { value: s, label: `${g.rows}×${g.cols} (${g.rows * g.cols} cells)` };
    }),
    size, (v) => { size = v; draw(); }, "Grid resolution",
  ));
  const pair = el("div", { class: "grid-pair" });
  const caption = el("p", { class: "small" });
  root.append(controls, pair, caption);

  const panels = meta.plans.map((p) => {
    const fig = el("figure", { class: "grid-panel" });
    const cap = el("figcaption", {}, el("strong", {}, p.label));
    const body = el("div", {});
    const tally = el("div", { class: "grid-tally" });
    fig.append(cap, body, tally);
    pair.append(fig);
    return { plan: p, fig, body, tally };
  });

  function draw() {
    const G: Grid = grid[size];
    const e = store.election;
    const color = partyColor();
    const width = panels[0].fig.clientWidth || 360;
    const cell = Math.floor(Math.min(width / G.cols, 420 / G.rows));
    const W = cell * G.cols, H = cell * G.rows;
    const at = new Map<string, GridCell>(G.cells.map((c) => [`${c.r},${c.c}`, c]));
    const share = (c: GridCell) => c.votes[e][0] / (c.votes[e][0] + c.votes[e][1]);
    const showNumbers = cell >= 26;

    for (const { plan, body, tally } of panels) {
      const dOf = (r: number, c: number) => at.get(`${r},${c}`)?.plans[plan.id].district;
      const svg = d3.create("svg").attr("viewBox", `-2 -2 ${W + 4} ${H + 4}`).attr("width", W + 4).attr("height", H + 4)
        .attr("role", "img").attr("aria-label", `${plan.label} on a ${G.rows} by ${G.cols} equal-population grid`);
      const gap = cell > 20 ? 2 : 1;
      svg.append("g").selectAll("rect").data(G.cells).join("rect")
        .attr("x", (c) => c.c * cell + gap / 2).attr("y", (c) => c.r * cell + gap / 2)
        .attr("width", cell - gap).attr("height", cell - gap).attr("rx", cell > 20 ? 3 : 1)
        .attr("fill", (c) => color(share(c)))
        .on("pointermove", (ev, c) => {
          const s = share(c);
          const mix = Object.entries(c.plans[plan.id].mix).map(([d, f]) => `${d}: ${pct(f, 0)}`).join(", ");
          showTip(ev, `<div class="tt-title">Cell row ${c.r + 1}, col ${c.c + 1}</div>
            <div class="tt-row"><span>Mostly</span><b>${c.counties.join(", ")}</b></div>
            <div class="tt-row"><span>People</span><b>${fmtInt(c.pop)}</b></div>
            <div class="tt-row"><span>Dem share</span><b>${pct(s)} (${lean(s)})</b></div>
            <div class="tt-row"><span>${plan.short} districts in cell</span><b>${mix}</b></div>`);
        })
        .on("pointerleave", hideTip);

      if (showNumbers) {
        svg.append("g").attr("class", "cell-labels").selectAll("text").data(G.cells).join("text")
          .attr("x", (c) => c.c * cell + cell / 2).attr("y", (c) => c.r * cell + cell / 2).attr("dy", "0.35em")
          .attr("class", (c) => (Math.abs(share(c) - 0.5) > 0.17 ? "on-dark" : ""))
          .text((c) => c.plans[plan.id].district);
      }

      // District boundaries: an edge wherever neighboring cells have different districts.
      const segs: [number, number, number, number][] = [];
      for (const c of G.cells) {
        const d = c.plans[plan.id].district;
        if (dOf(c.r, c.c + 1) !== d) segs.push([(c.c + 1) * cell, c.r * cell, (c.c + 1) * cell, (c.r + 1) * cell]);
        if (dOf(c.r + 1, c.c) !== d) segs.push([c.c * cell, (c.r + 1) * cell, (c.c + 1) * cell, (c.r + 1) * cell]);
        if (c.c === 0) segs.push([0, c.r * cell, 0, (c.r + 1) * cell]);
        if (c.r === 0) segs.push([c.c * cell, 0, (c.c + 1) * cell, 0]);
      }
      svg.append("g").attr("class", "grid-borders").selectAll("line").data(segs).join("line")
        .attr("x1", (s) => s[0]).attr("y1", (s) => s[1]).attr("x2", (s) => s[2]).attr("y2", (s) => s[3])
        .attr("stroke-width", cell > 20 ? 3 : 2);
      body.replaceChildren(svg.node()!);

      // Tally, Gridlandia-style: count cells by lean, then districts won by summed cell votes.
      const byD = d3.rollup(G.cells, (cs) => ({
        n: cs.length,
        dem: d3.sum(cs, (c) => c.votes[e][0]),
        rep: d3.sum(cs, (c) => c.votes[e][1]),
      }), (c) => c.plans[plan.id].district);
      const demCells = G.cells.filter((c) => share(c) > 0.5).length;
      const demDistricts = [...byD.values()].filter((v) => v.dem > v.rep).length;
      const missing = meta.n_districts - byD.size;
      tally.replaceChildren(
        el("div", {}, el("b", {}, `${demCells}`), ` of ${G.cells.length} cells lean Democratic`),
        el("div", {}, el("b", {}, `${demDistricts}`), ` of ${byD.size} grid districts won by Democrats`),
        ...(missing > 0 ? [el("div", { class: "small" }, `${missing} district${missing > 1 ? "s" : ""} too thin to win any cell at this resolution`)] : []),
      );
    }
    const G2 = grid[size];
    caption.textContent = `Each cell holds about ${fmtInt(Math.round(G2.pop_per_cell))} Missourians (equal-population rows north→south, then equal-population cells west→east). The number in a cell is the district holding most of its people; thick lines separate districts.`;
  }
  onResize(pair, draw);
  store.on(draw);
  onThemeChange(draw);
}
