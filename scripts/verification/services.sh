#!/usr/bin/env bash
set -euo pipefail
stack=(docker compose -p "larity-verify-$$-$RANDOM" -f scripts/verification/services.yml)
runner=
cleanup() {
  if [[ -n ${runner:-} ]]; then
    kill "$runner" 2>/dev/null || true
    for _ in {1..5}; do
      kill -0 "$runner" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "$runner" 2>/dev/null || true
    wait "$runner" || true
  fi
  # Large soaks can leave hundreds of thousands of temporary objects.
  if ! timeout --kill-after=15 600 "${stack[@]}" down -v; then
    printf 'Fixture cleanup failed or timed out. Retry with ' >&2
    printf '%q ' "${stack[@]}" >&2
    printf 'down -v\n' >&2
    exit 1
  fi
}
trap cleanup EXIT
"${stack[@]}" up -d --wait --wait-timeout 90
database=$("${stack[@]}" port database 5432)
queue=$("${stack[@]}" port queue 6379)
storage=$("${stack[@]}" port storage 9000)
curl --retry 20 --retry-connrefused --retry-delay 1 -fsS "http://$storage/health" >/dev/null
bun scripts/verification/services.js "$database" "$queue" "$storage"
export DATABASE_URL="postgresql://postgres:fixture@$database/postgres"
(cd packages/db && bun run deploy)
export LARITY_RELEASE=fixture
"${stack[@]}" exec -T database psql -U postgres -v ON_ERROR_STOP=1 -c "UPDATE meeting_admission SET release='fixture', capacity=100"
export REDIS_URL="redis://$queue" S3_ENDPOINT="http://$storage" S3_REGION=us-east-1
export S3_ACCESS_KEY_ID=fixture-access S3_SECRET_ACCESS_KEY=fixture-secret S3_AUDIO_BUCKET=verification
if [[ ${1:-} == alert-audio || ${1:-} == alert-reference || ${1:-} == alert-meeting || ${1:-} == alert-reference-meeting ]]; then
  export LIVE_AI_PROVIDER=meta SPECULATIVE_ENABLED=false REALTIME_PORT=0 LOG_LEVEL=error NODE_ENV=test
  export DEEPGRAM_ENDPOINTING_MS=180 DEEPGRAM_NO_DELAY=true
  export LIVE_ALERT_MODE="${LIVE_ALERT_MODE:-grouped}" TIER2_REASONING_EFFORT=low
  if [[ $1 == alert-reference-meeting ]]; then
    bash scripts/verification/alerts/reference.sh "${2:?Pass approved 16 kHz mono s16le audio}" --meeting "${3:?Pass approved SHA-256}"
    exit
  fi
  if [[ $1 == alert-meeting ]]; then
    timeout -k 10 3680 bun scripts/verification/alerts/speech-live.js "${2:?Pass approved 16 kHz mono s16le audio}" --meeting "${3:?Pass approved SHA-256}"
    exit
  fi
  if [[ $1 == alert-reference ]]; then
    bash scripts/verification/alerts/reference.sh "${2:?Pass the reviewed complex-speech HTML fixture}"
    exit
  fi
  timeout -k 10 205 bun scripts/verification/alerts/speech-live.js "${2:?Pass the reviewed complex-speech HTML fixture}"
  exit
fi
if [[ ${1:-} == ember ]]; then
  export LIVE_AI_PROVIDER=meta SPECULATIVE_ENABLED=true REALTIME_PORT=0 LOG_LEVEL=warn NODE_ENV=test
  export DEEPGRAM_ENDPOINTING_MS=180 DEEPGRAM_NO_DELAY=true
  timeout -k 5 105 bun scripts/verification/ember.js "${2:?Pass the Open Speech Repository WAV path}"
  exit
fi
if [[ ${1:-} == capacity ]]; then
  export LIVE_ALERT_MODE="${LIVE_ALERT_MODE:-grouped}"
  export MAX_CONNECTIONS="${MEETINGS:-100}" LOG_LEVEL=error REALTIME_PORT=0
  export SECONDS_TO_RUN="${SECONDS_TO_RUN:-32}"
  [[ $MAX_CONNECTIONS =~ ^[1-9][0-9]{0,2}$ && $SECONDS_TO_RUN =~ ^[1-9][0-9]{0,4}$ ]]
  # The default Compose fixtures share the Docker storage filesystem.
  free_kib=$("${stack[@]}" exec -T database df -Pk / | awk 'NR==2 { print $4 }')
  required_kib=$((MAX_CONNECTIONS * SECONDS_TO_RUN * 96 + 1048576))
  # Budget for the earliest possible first cut, then every 128 frames.
  # Read every manifest object after sealing at an assumed 250 GETs/s.
  frames=$((SECONDS_TO_RUN * 1000 / 32))
  objects=$((MAX_CONNECTIONS * 2 * (1 + (frames - 64 + 127) / 128)))
  budget=$((SECONDS_TO_RUN + 300 + (objects + 249) / 250))
  if [[ ${COMPRESSED_FIXTURE:-0} == 1 ]]; then
    # Only for compressible test tones after a measured storage calibration.
    # Check the actual Docker filesystem throughout the run, even if Bun stalls.
    floor_kib=$((16 * 1024 * 1024))
    (( free_kib > floor_kib + 1024 * 1024 )) || { echo "Insufficient headroom" >&2; exit 1; }
    bun scripts/verification/capacity.js &
    runner=$!
    deadline=$((SECONDS + budget))
    next_report=$SECONDS
    low_kib=$free_kib
    while kill -0 "$runner" 2>/dev/null; do
      if (( SECONDS > deadline )); then
        echo "Recording exercise exceeded its wall-clock limit" >&2
        exit 1
      fi
      if ! remaining=$(timeout --kill-after=5 10 "${stack[@]}" exec -T storage df -Pk /data | awk 'NR==2 { print $4 }') ||
        [[ ! $remaining =~ ^[0-9]+$ ]] || (( remaining < floor_kib )); then
        echo "Stopping recording exercise at the Docker free space limit or probe failure" >&2
        exit 1
      fi
      if (( remaining < low_kib )); then low_kib=$remaining; fi
      if (( SECONDS >= next_report )); then
        printf '{"storageFreeKiB":%d,"storageLowKiB":%d,"storageStartKiB":%d}\n' "$remaining" "$low_kib" "$free_kib"
        next_report=$((SECONDS + 60))
      fi
      sleep 15
    done
    status=0
    wait "$runner" || status=$?
    unset runner
    printf '{"storageLowKiB":%d,"storageStartKiB":%d}\n' "$low_kib" "$free_kib"
    exit "$status"
  fi
  if (( free_kib < required_kib )); then
    echo "Insufficient Docker storage for this recording exercise ($required_kib KiB required, $free_kib available)" >&2
    exit 1
  fi
  timeout --kill-after=10 "$budget" bun scripts/verification/capacity.js
  exit 0
fi
bun scripts/verification/domain.js
bun scripts/verification/admission.js
bun scripts/verification/recording.js "$storage"
bun scripts/verification/runtime.js
bun scripts/verification/memory.js

# Restore into a fresh database so the drill cannot overwrite its source.
"${stack[@]}" exec -T database bash -euo pipefail -c '
  createdb -U postgres restored
  pg_dump -U postgres -Fc postgres | pg_restore -U postgres --exit-on-error -d restored
  snapshot() {
    psql -U postgres -d "$1" -At -v ON_ERROR_STOP=1 -c "SELECT * FROM meeting_runtimes ORDER BY 1,2" | sha256sum
  }
  rows=$(psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM meeting_runtimes")
  test "$rows" -gt 0
  source_hash=$(snapshot postgres)
  restored_hash=$(snapshot restored)
  test "$source_hash" = "$restored_hash"
  psql -U postgres -d restored -v ON_ERROR_STOP=1 -c "UPDATE meeting_runtimes SET generation = generation + 1"
  changed_hash=$(snapshot restored)
  test "$source_hash" != "$changed_hash"
  echo "Restored PostgreSQL backup and matched meeting runtimes"
'
