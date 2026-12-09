#!/usr/bin/env bash
# Run this Mac's share of the Missouri ensembles alongside the server, and keep
# copying finished checkpoints to the server so nothing is lost if the Mac sleeps
# or shuts down. Safe to stop at any time; the server merges whatever arrived.
#
#   analysis/run_mac_share.sh            # start (returns immediately)
#   pkill -f run_mac_share               # stop the sync loop
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p logs
REMOTE="${REMOTE:-nuc-lab:code/redistricting-mo-ensemble/analysis/build/mo/ensemble}"
STEPS="${STEPS:-25000}"
F='warn|_internal_bipartition|pair reselection|MarkovChain proposal|different pair|choke-point|merged districts|appropriate population|^\s*$'

run() {  # run <variant> <chains>
  nohup caffeinate -i .venv/bin/python ensemble.py run mo --variant "$1" --steps "$STEPS" --chains "$2" \
    --tag mac --seed 2026 --checkpoint 1000 --no-summarize 2>&1 | grep --line-buffered -v -i -E "$F" \
    > "logs/mac-$1.log" &
}
run county 4
run places 2
run places_kc 2

# Push this Mac's checkpoints to the server every 10 minutes until all chains finish.
nohup bash -c '
  while pgrep -f "ensemble.py run mo .*--tag mac" >/dev/null; do
    for v in county places places_kc; do
      rsync -az --include "chain_mac-*.npz" --exclude "*" "build/mo/ensemble/$v/" "'"$REMOTE"'/$v/" 2>/dev/null || true
    done
    sleep 600
  done
  for v in county places places_kc; do
    rsync -az --include "chain_mac-*.npz" --exclude "*" "build/mo/ensemble/$v/" "'"$REMOTE"'/$v/" || true
  done
  echo "mac share finished and synced $(date)"
' > logs/mac-sync.log 2>&1 &
echo "started; logs in analysis/logs/"
