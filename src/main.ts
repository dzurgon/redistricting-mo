import "./style.css";
import { loadEnsemble, loadState } from "./data";
import { el, pct, store } from "./util";
import { mountGridToy } from "./viz/gridToy";
import { mountMapCompare } from "./viz/mapCompare";
import { mountDistrictTable, mountMetricCards, mountStaircase } from "./viz/metrics";
import { mountGridState } from "./viz/gridState";
import { mountEnsemble } from "./viz/ensemble";

const STATE = "mo";

function $(id: string) {
  return document.getElementById(id) as HTMLElement;
}

async function main() {
  mountGridToy($("fig-toy"));

  const loading = ["fig-maps", "fig-staircase", "fig-metrics", "fig-grid", "fig-ensemble"].map($);
  loading.forEach((n) => n.append(el("div", { class: "loading" }, "Loading data…")));

  try {
    const [data, ens] = await Promise.all([loadState(STATE), loadEnsemble(STATE)]);
    loading.forEach((n) => n.replaceChildren());

    const sel = $("election") as HTMLSelectElement;
    for (const e of data.meta.elections) sel.append(el("option", { value: e.id }, e.label));
    sel.value = store.election;
    sel.addEventListener("change", () => store.set({ election: sel.value }));

    const p25 = data.meta.plans.find((p) => p.id === "2025");
    if (p25) $("split-note").textContent = `For the 2025 map, ${pct(p25.split_precinct_pop_share)} of residents live in precincts it splits.`;

    mountMapCompare($("fig-maps"), data);
    mountStaircase($("fig-staircase"), data);
    mountMetricCards($("fig-metrics"), data);
    mountDistrictTable($("fig-district-table"), data);
    mountGridState($("fig-grid"), data);
    mountEnsemble($("fig-ensemble"), data, ens);
  } catch (err) {
    console.error(err);
    loading.forEach((n) => n.replaceChildren(el("div", { class: "placeholder" }, `Could not load data: ${(err as Error).message}`)));
  }
}

main();
