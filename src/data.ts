// Types + loaders for the precomputed JSON in public/data/<state>/.
// URLs are built from Vite's BASE_URL so the site works under /redistricting-mo/.

export interface Election { id: string; label: string }
export interface PlanInfo { id: string; label: string; short: string; description: string; split_precinct_pop_share: number }
export interface Place { name: string; lon: number; lat: number }

export interface Meta {
  state: string;
  name: string;
  n_districts: number;
  population: number;
  ideal_pop: number;
  n_precincts: number;
  plans: PlanInfo[];
  elections: Election[];
  statewide: Record<string, { dem: number; rep: number; share: number }>;
  places: Place[];
  grid_sizes: [number, number][];
  bounds: [number, number, number, number];
}

export interface PlanMetrics {
  dem_seats: number;
  efficiency_gap: number;
  mean_median: number;
  partisan_bias: number;
  sorted_shares: number[];
}

export interface District {
  district: string;
  pop: number;
  pop_dev: number;
  vap: number;
  vap_share: { white: number; black: number; hisp: number; asian: number };
  n_counties: number;
  polsby_popper: number;
  reock: number;
  area_km2: number;
  votes: Record<string, { dem: number; rep: number; share: number }>;
}

export interface Plan {
  districts: District[];
  metrics: Record<string, PlanMetrics>;
  county_splits: { n_split: number; counties: { county: string; fips: string; pieces: Record<string, number> }[] };
}

export interface GridCell {
  r: number;
  c: number;
  pop: number;
  votes: Record<string, [number, number]>;
  plans: Record<string, { district: string; mix: Record<string, number> }>;
  counties: string[];
}
export interface Grid { rows: number; cols: number; pop_per_cell: number; cells: GridCell[] }

export interface VtdValues {
  geoid: string[];
  pop: number[];
  area_km2: number[];
  plans: Record<string, string[]>;
  share: Record<string, (number | null)[]>;
}

export interface Rank { below: number; at_or_below: number }
export interface Hist { lo: number; hi: number; counts: number[] }
export interface EnsembleElection {
  ranks: { q: number[]; mean: number; hist: Hist }[];
  seats: Record<string, number>;
  efficiency_gap: { q: number[]; hist: Hist };
  mean_median: { q: number[]; hist: Hist };
  partisan_bias: { q: number[]; values: Record<string, number> };
  sample: number[][];
  enacted_rank: Record<string, {
    dem_seats: Rank; efficiency_gap: Rank; mean_median: Rank; partisan_bias: Rank; per_rank: Rank[];
  }>;
}
export interface Ensemble {
  state: string;
  generated: string;
  n_plans: number;
  n_chains: number;
  steps_per_chain: number[];
  pop_tolerance: number;
  county_surcharge: number;
  burn_in: number;
  quantiles: number[];
  cut_edges: { q: number[]; hist: Hist };
  county_splits: Record<string, number>;
  enacted: Record<string, { cut_edges: number; county_splits: number; elections: Record<string, PlanMetrics> }>;
  enacted_rank_compactness: Record<string, { cut_edges: Rank; county_splits: Rank }>;
  elections: Record<string, EnsembleElection>;
}

type FC = GeoJSON.FeatureCollection;

const BASE = import.meta.env.BASE_URL;

export function dataUrl(state: string, file: string): string {
  return `${BASE}data/${state}/${file}`;
}

const cache = new Map<string, Promise<unknown>>();
export function load<T>(state: string, file: string): Promise<T> {
  const url = dataUrl(state, file);
  if (!cache.has(url)) {
    cache.set(url, fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${r.status} loading ${url}`);
      return r.json();
    }));
  }
  return cache.get(url) as Promise<T>;
}

export interface StateBundle {
  meta: Meta;
  plans: Record<string, Plan>;
  grid: Record<string, Grid>;
  vtd: FC;
  vtdValues: VtdValues;
  counties: FC;
  districts: Record<string, FC>;
}

export async function loadState(state: string): Promise<StateBundle> {
  const meta = await load<Meta>(state, "meta.json");
  const [plans, grid, vtd, vtdValues, counties, ...districts] = await Promise.all([
    load<Record<string, Plan>>(state, "plans.json"),
    load<Record<string, Grid>>(state, "grid.json"),
    load<FC>(state, "vtd.geojson"),
    load<VtdValues>(state, "vtd_values.json"),
    load<FC>(state, "counties.geojson"),
    ...meta.plans.map((p) => load<FC>(state, `districts_${p.id}.geojson`)),
  ]);
  return {
    meta, plans, grid, vtd, vtdValues, counties,
    districts: Object.fromEntries(meta.plans.map((p, i) => [p.id, districts[i]])),
  };
}

export async function loadEnsemble(state: string): Promise<Ensemble | null> {
  try {
    return await load<Ensemble>(state, "ensemble.json");
  } catch {
    return null;
  }
}
