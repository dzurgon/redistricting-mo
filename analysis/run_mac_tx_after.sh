#!/usr/bin/env bash
# After this Mac's Missouri share finishes, run 8 Texas chains and keep syncing them to the server.
set -uo pipefail
cd "$(dirname "$0")"
REMOTE="${REMOTE:-nuc-lab:code/redistricting-mo-ensemble/analysis/build/tx/ensemble/county}"
F='warn|_internal_bipartition|pair reselection|MarkovChain proposal|different pair|choke-point|merged districts|appropriate population|^\s*$'
while pgrep -f "ensemble.py run mo .*--tag mac" >/dev/null; do sleep 60; done
nohup caffeinate -i .venv/bin/python ensemble.py run tx --variant county --steps 25000 --chains 8 --tag mac \
  --seed 2026 --checkpoint 1000 --no-summarize 2>&1 | grep --line-buffered -v -i -E "$F" > logs/mac-tx.log &
sleep 120
ssh nuc-lab "mkdir -p code/redistricting-mo-ensemble/analysis/build/tx/ensemble/county"
while pgrep -f "ensemble.py run tx .*--tag mac" >/dev/null; do
  rsync -az --include "chain_mac-*.npz" --exclude "*" build/tx/ensemble/county/ "$REMOTE/" 2>/dev/null || true
  sleep 600
done
rsync -az --include "chain_mac-*.npz" --exclude "*" build/tx/ensemble/county/ "$REMOTE/" || true
echo "mac tx share finished and synced $(date)"
