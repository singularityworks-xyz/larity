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
bun scripts/verification/domain.js
bun scripts/verification/recording.js "$storage"
export REDIS_URL="redis://$queue" S3_ENDPOINT="http://$storage" S3_REGION=us-east-1
export S3_ACCESS_KEY_ID=fixture-access S3_SECRET_ACCESS_KEY=fixture-secret S3_AUDIO_BUCKET=verification
bun scripts/verification/runtime.js
bun scripts/verification/memory.js
