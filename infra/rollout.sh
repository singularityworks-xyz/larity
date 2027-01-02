#!/usr/bin/env bash
set -euo pipefail
: "${KUBE_CONTEXT:?}" "${NAMESPACE:?}" "${DATABASE_URL:?}"
cluster=(kubectl --context "$KUBE_CONTEXT" -n "$NAMESPACE")
idle() {
  local count
  [[ $(psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -c "SELECT capacity FROM meeting_admission WHERE id=1") == 0 ]] || { echo "Pause admission before rollout" >&2; exit 1; }
  count=$(psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM meeting_runtimes WHERE state IN ('LIVE','DRAINING','SEALED','PROCESSING')")
  [[ $count == 0 ]] || { echo "Close admission and drain meetings and post-meeting jobs first" >&2; exit 1; }
}
idle
for slot in realtime-a realtime-b realtime-c shared; do
  idle
  bun infra/platform.js "$slot" | "${cluster[@]}" apply -f -
  if [[ $slot == shared ]]; then
    for app in workers control edge; do
      "${cluster[@]}" rollout status deployment/"$app" --timeout=5m
    done
  else
    "${cluster[@]}" rollout status deployment/"$slot" --timeout=5m
  fi
done
