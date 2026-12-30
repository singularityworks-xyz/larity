#!/usr/bin/env bash
# Billable. Use a separate process for each pinned replay meeting.
set -euo pipefail
if [[ $# -lt 2 || $# -gt 3 || $1 != --live || ($# == 3 && $3 != --amounts) ]]; then
  echo "Usage: bash scripts/verification/alerts/commercial-series.sh --live NEW_DIRECTORY [--amounts]" >&2
  exit 2
fi
umask 077
dir=$2
shift 2
mkdir -- "$dir"
revision=$(git rev-parse HEAD)
export NODE_ENV=test LOG_LEVEL=error LARITY_RELEASE=fixture LIVE_ALERT_MODE=grouped
export DEEPGRAM_STREAM_LANGUAGE=en DEEPGRAM_ENDPOINTING_MS=180 DEEPGRAM_NO_DELAY=true
export DEEPGRAM_DIARIZE_MIC=true SPECULATIVE_ENABLED=false LC_ALL=C
TIMEFORMAT='%R %U %S'
for n in 1 2 3 4 5; do
  arms=(control commercial)
  if (( n % 2 == 0 )); then arms=(commercial control); fi
  for arm in "${arms[@]}"; do
    test "$(git rev-parse HEAD)" = "$revision"
    git diff --quiet HEAD -- packages scripts/verification/alerts
    { time timeout 55 bun scripts/verification/alerts/commercial-live.js --live "$arm" "$@" >"$dir/$n-$arm.log" 2>&1; } 2>"$dir/$n-$arm.time"
    echo "Finished $n $arm" >&2
  done
done
bun scripts/verification/alerts/commercial-report.js --collect "$dir" --alternating >"$dir/observations.jsonl"
bun scripts/verification/alerts/commercial-report.js "$dir/observations.jsonl"
