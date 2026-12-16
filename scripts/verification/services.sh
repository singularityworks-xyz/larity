#!/usr/bin/env bash
set -euo pipefail
stack=(docker compose -p "larity-verify-$$-$RANDOM" -f scripts/verification/services.yml)
cleanup() { "${stack[@]}" down -v; }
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
if [[ ${1:-} == capacity ]]; then
  export MAX_CONNECTIONS="${MEETINGS:-100}" LOG_LEVEL=error REALTIME_PORT=0
  export SECONDS_TO_RUN="${SECONDS_TO_RUN:-32}"
  [[ $MAX_CONNECTIONS =~ ^[1-9][0-9]{0,2}$ && $SECONDS_TO_RUN =~ ^[1-9][0-9]{0,4}$ ]]
  # The default Compose fixtures share the Docker storage filesystem.
  free_kib=$("${stack[@]}" exec -T database df -Pk / | awk 'NR==2 { print $4 }')
  required_kib=$((MAX_CONNECTIONS * SECONDS_TO_RUN * 96 + 1048576))
  if (( free_kib < required_kib )); then
    echo "Insufficient Docker storage for this recording exercise ($required_kib KiB required, $free_kib available)" >&2
    exit 1
  fi
  bun scripts/verification/capacity.js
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
