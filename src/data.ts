import { makeStore, type Store } from "./util";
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
  census_places: {
    protect_max_frac: number; n_incorporated: number; n_protected_by_rule: number;
    largest: CensusPlace[]; watch: CensusPlace[];
  } | null;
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

export interface PlaceSplit {
  place: string; name: string; pop: number; frac_of_district: number;
  protected_by_rule: boolean; pieces: Record<string, number>;
}
export interface CensusPlace {
  place: string; name: string; pop: number; frac_of_district: number;
  protected_by_rule: boolean; vtd_pop_captured: number;
}
export interface Plan {
  place_splits: PlaceSplit[];
  districts: District[];
  metrics: Record<string, PlanMetrics>;
  county_splits: { n_split: number; counties: { county: string; fips: string; pieces: Record<string, number> }[] };
}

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
  ranks: { q: number[]; mean: number }[];
  seats: Record<string, number>;
  efficiency_gap: { q: number[]; hist: Hist };
  mean_median: { q: number[]; hist: Hist };
  partisan_bias: { q: number[] };
  sample: number[][];
  enacted_rank: Record<string, {
    dem_seats: Rank; efficiency_gap: Rank; mean_median: Rank; partisan_bias: Rank; per_rank: Rank[];
  }>;
}
export interface WatchStats {
  n_districts: Record<string, number>;
  max_share: { q: number[]; hist: Hist };
  kept_whole: number;
  enacted_rank: Record<string, { max_share: Rank }>;
}
export interface Ensemble {
  state: string;
  variant: string;
  label: string;
  description: string;
  generated: string;
  n_plans: number;
  n_chains: number;
  pop_tolerance: number;
  county_surcharge: number;
  burn_in: number;
  n_protected_places: number;
  quantiles: number[];
  county_splits: Record<string, number>;
  watch: { n_plans: number; places: Record<string, WatchStats> } | null;
  enacted: Record<string, {
    cut_edges: number; county_splits: number;
    watch?: Record<string, { n_districts: number; max_share: number }>;
    elections: Record<string, PlanMetrics>;
  }>;
  elections: Record<string, EnsembleElection>;
}
export interface EnsembleIndexEntry { id: string; label: string; description: string; n_plans: number; file: string }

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
  store: Store;
  meta: Meta;
  plans: Record<string, Plan>;
  vtd: FC;
  vtdValues: VtdValues;
  counties: FC;
  districts: Record<string, FC>;
}

export async function loadState(state: string): Promise<StateBundle> {
  const meta = await load<Meta>(state, "meta.json");
  const [plans, vtd, vtdValues, counties, ...districts] = await Promise.all([
    load<Record<string, Plan>>(state, "plans.json"),
    load<FC>(state, "vtd.geojson"),
    load<VtdValues>(state, "vtd_values.json"),
    load<FC>(state, "counties.geojson"),
    ...meta.plans.map((p) => load<FC>(state, `districts_${p.id}.geojson`)),
  ]);
  return {
    store: makeStore("comp"), meta, plans, vtd, vtdValues, counties,
    districts: Object.fromEntries(meta.plans.map((p, i) => [p.id, districts[i]])),
  };
}

/** All ensemble variants listed in ensembles.json (empty if none were generated). */
export async function loadEnsembles(state: string): Promise<Ensemble[]> {
  try {
    const idx = await load<EnsembleIndexEntry[]>(state, "ensembles.json");
    return await Promise.all(idx.map((v) => load<Ensemble>(state, v.file)));
  } catch {
    return [];
  }
}
