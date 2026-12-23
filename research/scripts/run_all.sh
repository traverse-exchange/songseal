#!/usr/bin/env bash
# Repeat every measurement in research/2026-12-22-v4-measurements.md.
# Usage: PYTHON=path/to/python research/scripts/run_all.sh WORKDIR
# Needs Node 24 with `npm ci` done, Python 3.11+ with research/scripts/requirements.txt,
# ffmpeg, curl, dpkg-deb and a Chromium that Playwright can start (or CHROMIUM=path).
# Takes about 15 minutes on four cores and downloads about 360 MB on the first run.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mkdir -p "${1:?Usage: run_all.sh WORKDIR}" && cd "$1" && pwd)
py=${PYTHON:-python3}
s=research/scripts
js=$work/js
res=$work/res
mkdir -p "$res" "$work/browser"
ln -sfn "$PWD/node_modules" "$work/node_modules"

node $s/build.mjs "$js"
"$py" $s/songseal_ref.py check .
"$py" $s/prepare_corpus.py "$work"
pids=()
for shard in 0 1 2 3; do node "$js/seal_corpus.mjs" "$work" $shard 4 & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done

node "$js/interop.mjs" "$work/interop" $s/interop_expected.json
"$py" $s/songseal_ref.py decode "$work/interop/stereo-44k.wav" "pässwörd 🔑"
"$py" $s/songseal_ref.py encode "$work/interop/mono-8k.wav" "$work/browser/from-python.wav" interop "sealed by the second encoder"
node "$js/integrity.mjs" "$res/integrity.json"
node "$js/conversions.mjs" "$work" "$res/conversions.json"
"$py" $s/fidelity.py "$work" "$res/fidelity.json"

# Timing runs last and alone, so nothing else competes for the processor.
: > "$res/performance.jsonl"
for _ in 1 2 3; do
  for job in "30 100" "180 100" "300 100" "1800 100" "180 10000" "180 100000" "180 1000000"; do
    # shellcheck disable=SC2086
    node "$js/performance.mjs" $job >> "$res/performance.jsonl"
  done
done
"$py" $s/summarize_performance.py "$res/performance.jsonl" "$res/performance.json"
node "$js/browser.mjs" "$work" "$js" "$res/browser.json"
echo "Results are in $res"
