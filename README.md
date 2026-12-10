# 2025 Missouri Redistricting Analysis

An interactive explainer of Missouri's 2025 mid-decade congressional map (HB 1),
which voters rejected via Proposition A in November 2026. It compares the 2022 and
2025 maps with vote and demographic metrics and places both maps in GerryChain
ensembles. A Texas section applies the same tools to Texas's 2025 map.

Served as static files at `https://pustl.com/redistricting-mo/`.

## Layout

```
analysis/              Python pipeline (no runtime backend)
  states/<st>.toml     per-state config: data URLs, plans, elections, ensemble rules
  build_state.py       maps, district + plan metrics, city splits, geometry -> public/data/<st>/
  ensemble.py          standalone GerryChain ReCom CLI -> public/data/<st>/ensemble_<variant>.json
  common.py            config loading + partisan metrics
  build/<st>/graph.json  precinct adjacency graph (input to ensemble.py)
public/data/<st>/      precomputed JSON the site reads
src/                   Vite + TypeScript + D3 front end
index.html             article text
```

## Reproduce

```bash
cd analysis
uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r pyproject.toml
.venv/bin/python build_state.py mo          # ~20 s; downloads inputs to analysis/raw/mo/
```

Ensemble (long; run on a server in tmux). It needs only `build/<st>/graph.json`,
`states/<st>.toml` and the Python deps:

```bash
.venv/bin/python ensemble.py run mo --steps 25000 --chains 16 --seed 2026
.venv/bin/python ensemble.py summarize mo   # re-merge checkpoints at any time
```

Site:

```bash
npm install
npm run dev        # http://localhost:5173/redistricting-mo/
npm run build      # -> dist/, base path /redistricting-mo/
```

Editing the article text: with `npm run dev` running, click **Edit text** (bottom right, or ⌘E), click any paragraph, heading or list item and type. ⌘S writes the changed blocks straight into `index.html` (nothing else in the file is touched), then commit and deploy as usual. Enter is disabled so one block stays one block; add or remove whole paragraphs in `index.html` itself. The editor exists only in the dev server (`devtools/textEditorPlugin.ts`, `src/dev/textEditor.ts`) and is not in the built site.

## Adding a state

Copy `analysis/states/mo.toml` to `analysis/states/<st>.toml`. Then point it at that
state's ALARM VTD CSV, TIGER VTD shapes and plan shapefiles, and run the same two
scripts with `<st>`. `states/tx.toml` is an example.

## Data

- Precinct population, VAP by race and 2016–2020 statewide results: [ALARM Project census-2020](https://github.com/alarm-redist/census-2020) (VEST returns reallocated to 2020 VTDs).
- VTD shapes and 2022 districts: U.S. Census TIGER/Line.
- Missouri 2025 map (HB 1): [MSDIS](https://data-msdis.opendata.arcgis.com/datasets/ee1971b86cce43d4b92b5ce614866a18).
- Texas 2025 map (PLANC2333): [Texas Legislative Council](https://data.capitol.texas.gov/dataset/planc2333).
