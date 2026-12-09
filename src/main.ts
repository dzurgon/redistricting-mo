import "./style.css";
import { loadEnsembles, loadState, type StateBundle } from "./data";
import { el, pct } from "./util";
import { mountGridToy } from "./viz/gridToy";
import { mountMapCompare } from "./viz/mapCompare";
import { mountDistrictTable, mountMetricCards, mountStaircase } from "./viz/metrics";
import { mountCityPanel, mountEnsemble, mountVariantTable } from "./viz/ensemble";
import { mountCitySplits } from "./viz/cities";

function $(id: string) {
  return document.getElementById(id) as HTMLElement | null;
}

/** Fill an election <select> and wire it to the section's store. */
function wireElection(sel: HTMLSelectElement | null, data: StateBundle) {
  if (!sel) return;
  for (const e of data.meta.elections) sel.append(el("option", { value: e.id }, e.label));
  sel.value = data.store.election;
  sel.addEventListener("change", () => data.store.set({ election: sel.value }));
}

/** Mount every figure for one state. Figure ids are `<prefix>-<name>`; absent ids are skipped. */
async function mountState(state: string, prefix: string, opts: { electionSelect: string; cityPlace?: string; watch?: string[] }) {
  const ids = ["maps", "staircase", "metrics", "cities", "ensemble", "variants", "city-panel"].map((n) => `${prefix}-${n}`);
  const nodes = ids.map($).filter((n): n is HTMLElement => !!n);
  nodes.forEach((n) => n.append(el("div", { class: "loading" }, "Loading data…")));
  try {
    const [data, ensembles] = await Promise.all([loadState(state), loadEnsembles(state)]);
    nodes.forEach((n) => n.replaceChildren());
    wireElection($(opts.electionSelect) as HTMLSelectElement | null, data);
    const at = (n: string) => $(`${prefix}-${n}`);
    if (at("maps")) mountMapCompare(at("maps")!, data);
    if (at("staircase")) mountStaircase(at("staircase")!, data);
    if (at("metrics")) mountMetricCards(at("metrics")!, data);
    if (at("district-table")) mountDistrictTable(at("district-table")!, data);
    if (at("cities")) mountCitySplits(at("cities")!, data);
    if (at("variants")) mountVariantTable(at("variants")!, data, ensembles, opts.cityPlace);
    if (at("city-panel") && opts.watch) mountCityPanel(at("city-panel")!, data, ensembles, opts.watch);
    if (at("ensemble")) mountEnsemble(at("ensemble")!, data, ensembles, "county");
    return data;
  } catch (err) {
    console.error(err);
    nodes.forEach((n) => n.replaceChildren(el("div", { class: "placeholder" }, `Could not load data: ${(err as Error).message}`)));
    return null;
  }
}

async function main() {
  mountGridToy($("fig-toy")!);
  const mo = await mountState("mo", "mo", { electionSelect: "election", cityPlace: "2938000", watch: ["2938000"] });
  if (mo) {
    const p25 = mo.meta.plans.find((p) => p.id === "2025");
    const note = $("split-note");
    if (p25 && note) note.textContent = `For Missouri's 2025 map, ${pct(p25.split_precinct_pop_share)} of residents live in precincts it splits.`;
  }
  await mountState("tx", "tx", { electionSelect: "tx-election", watch: ["4835000", "4819000", "4805000"] });
}

main();
