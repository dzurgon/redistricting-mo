// Side-by-side real-geography maps of each plan: precincts shaded by partisan
// lean, district outlines on top, with a zoom to the metro areas.
import * as d3 from "d3";
import type { StateBundle } from "../data";
import { el, fmtInt, hideTip, lean, onResize, onThemeChange, partyColor, pct, segmented, showTip } from "../util";

type FC = GeoJSON.FeatureCollection;

export function mountMapCompare(root: HTMLElement, data: StateBundle) {
  const { meta, vtd, vtdValues, counties, districts, plans } = data;
  const views = [{ value: "state", label: meta.name }, ...meta.places.map((p) => ({ value: p.name, label: p.name }))];
  let view = "state";

  const controls = el("div", { class: "controls" });
  controls.append(segmented(views, view, (v) => { view = v; draw(); }, "Map zoom"));
  const grid = el("div", { class: "map-pair" });
  const legend = el("div", { class: "legend-row" });
  root.append(controls, grid, legend);

  const panels = meta.plans.map((p) => {
    const fig = el("figure", { class: "map-panel" });
    const cap = el("figcaption", {}, el("strong", {}, p.label), el("span", { class: "sub" }));
    const svg = d3.select(fig).append("svg").attr("role", "img").attr("aria-label", `${p.label}: districts over precinct partisan lean`);
    fig.prepend(cap);
    grid.append(fig);
    return { plan: p, fig, svg, cap };
  });

  function bboxFor(name: string): FC | null {
    const place = meta.places.find((p) => p.name === name);
    if (!place) return null;
    const dx = 0.55, dy = 0.42;
    return {
      type: "FeatureCollection",
      features: [{
        type: "Feature", properties: {},
        geometry: { type: "MultiPoint", coordinates: [[place.lon - dx, place.lat - dy], [place.lon + dx, place.lat + dy]] },
      }],
    };
  }

  function draw() {
    const width = panels[0].fig.clientWidth || 400;
    const height = Math.round(width * 0.86);
    const color = partyColor();
    const e = data.store.election;
    const shares = vtdValues.share[e];
    const target = view === "state" ? (vtd as FC) : bboxFor(view)!;
    const projection = d3.geoConicConformal().parallels([36.5, 40.5]).rotate([92.5, 0]).fitSize([width, height], target as d3.ExtendedFeatureCollection);
    const path = d3.geoPath(projection);
    const centroids = vtd.features.map((f) => {
      const c = path.centroid(f as never);
      return Number.isFinite(c[0]) ? (c as [number, number]) : null;
    });
    grid.classList.toggle("zoomed", view !== "state");

    for (const { plan, svg, cap } of panels) {
      const P = plans[plan.id];
      const m = P.metrics[e];
      (cap.querySelector(".sub") as HTMLElement).textContent = ` · ${m.dem_seats} Dem / ${meta.n_districts - m.dem_seats} Rep seats`;
      svg.attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height);
      svg.selectAll("*").remove();
      const clipId = `clip-${meta.state}-${plan.id}`;
      svg.append("clipPath").attr("id", clipId).append("rect").attr("width", width).attr("height", height);
      const g = svg.append("g").attr("clip-path", `url(#${clipId})`);

      g.append("g").attr("class", "vtd")
        .selectAll("path").data(vtd.features).join("path")
        .attr("d", path as never)
        .attr("fill", (_, i) => (shares[i] == null ? "var(--surface-2)" : color(shares[i]!)));
      g.append("path").datum(counties as FC).attr("class", "county-lines").attr("d", path as never);

      const dfc = districts[plan.id] as FC;
      const byId = new Map(P.districts.map((d) => [d.district, d]));
      g.append("g").attr("class", "district-lines")
        .selectAll("path").data(dfc.features).join("path")
        .attr("d", path as never)
        .attr("tabindex", 0)
        .attr("aria-label", (f) => `District ${f.properties!.district}`)
        .on("pointermove focus", function (event, f) {
          const d = byId.get(String(f.properties!.district))!;
          d3.select(this).raise().classed("hover", true);
          const v = d.votes[e];
          showTip(event as MouseEvent, `
            <div class="tt-title">${plan.short} map · District ${d.district}</div>
            <div class="tt-row"><span>Dem two-party share</span><b>${pct(v.share)} (${lean(v.share)})</b></div>
            <div class="tt-row"><span>Winner</span><b>${v.share > 0.5 ? "Democrat" : "Republican"}</b></div>
            <div class="tt-row"><span>Black VAP</span><b>${pct(d.vap_share.black)}</b></div>
            <div class="tt-row"><span>White VAP</span><b>${pct(d.vap_share.white)}</b></div>
            <div class="tt-row"><span>Population</span><b>${fmtInt(d.pop)}</b></div>
            <div class="tt-row"><span>Counties touched</span><b>${d.n_counties}</b></div>
            <div class="tt-row"><span>Polsby–Popper</span><b>${d.polsby_popper.toFixed(2)}</b></div>`);
        })
        .on("pointerleave blur", function () { d3.select(this).classed("hover", false); hideTip(); });

      // District number labels: place each at the visible precinct of that district
      // nearest the area-weighted center of its visible precincts, so labels stay
      // inside the district and inside the current zoom window.
      const assign = vtdValues.plans[plan.id];
      const acc = new Map<string, { sx: number; sy: number; w: number; pts: [number, number][] }>();
      centroids.forEach((xy, i) => {
        if (!xy || xy[0] < 8 || xy[0] > width - 8 || xy[1] < 8 || xy[1] > height - 8) return;
        const d = assign[i];
        const a = acc.get(d) ?? { sx: 0, sy: 0, w: 0, pts: [] };
        const w = vtdValues.area_km2[i] + 0.01;
        a.sx += xy[0] * w; a.sy += xy[1] * w; a.w += w; a.pts.push(xy);
        acc.set(d, a);
      });
      const candidates = [...acc.entries()].filter(([, a]) => a.pts.length >= 3).map(([d, a]) => {
        const cx = a.sx / a.w, cy = a.sy / a.w;
        const best = d3.least(a.pts, (p) => (p[0] - cx) ** 2 + (p[1] - cy) ** 2)!;
        return { d, x: best[0], y: best[1], w: a.w };
      }).sort((p, q) => q.w - p.w);
      // Skip labels that would collide with a larger district's label (dense metros).
      const labels: typeof candidates = [];
      for (const c of candidates) {
        if (labels.every((l) => (l.x - c.x) ** 2 + (l.y - c.y) ** 2 > 18 ** 2)) labels.push(c);
      }
      g.append("g").attr("class", "district-labels")
        .selectAll("text").data(labels).join("text")
        .attr("transform", (l) => `translate(${l.x},${l.y})`)
        .attr("dy", "0.35em")
        .text((l) => l.d);

      // Places
      const pg = g.append("g").attr("class", "places");
      for (const p of meta.places) {
        const xy = projection([p.lon, p.lat]);
        if (!xy || xy[0] < 0 || xy[0] > width || xy[1] < 0 || xy[1] > height) continue;
        pg.append("circle").attr("cx", xy[0]).attr("cy", xy[1]).attr("r", 2.5);
        pg.append("text").attr("x", xy[0] + 5).attr("y", xy[1] - 5).text(p.name);
      }
    }
    drawLegend(legend, color);
  }

  onResize(grid, draw);
  data.store.on(draw);
  onThemeChange(draw);
}

export function drawLegend(node: HTMLElement, color: (s: number) => string) {
  const w = 240, h = 10;
  const svg = d3.create("svg").attr("width", w + 20).attr("height", 34).attr("aria-hidden", "true");
  const id = `lg-${Math.random().toString(36).slice(2, 8)}`;
  const grad = svg.append("defs").append("linearGradient").attr("id", id);
  d3.range(0, 1.01, 0.1).forEach((t) => grad.append("stop").attr("offset", `${t * 100}%`).attr("stop-color", color(0.1 + t * 0.8)));
  svg.append("rect").attr("x", 10).attr("width", w).attr("height", h).attr("rx", 2).attr("fill", `url(#${id})`);
  const x = d3.scaleLinear().domain([0.1, 0.9]).range([10, 10 + w]);
  [[0.1, "R+80"], [0.3, "R+40"], [0.5, "Even"], [0.7, "D+40"], [0.9, "D+80"]].forEach(([v, t]) => {
    svg.append("text").attr("x", x(v as number)).attr("y", 26).attr("text-anchor", "middle").attr("class", "axis-text").text(t as string);
  });
  node.replaceChildren(el("span", { class: "legend-label" }, "Precinct two-party lean"), svg.node()!,
    el("span", { class: "legend-label" }, "Thick lines: congressional districts"));
}
