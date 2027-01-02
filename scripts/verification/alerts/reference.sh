#!/usr/bin/env bash
# Fixed adaptive reference. Execute against the disposable, additive schema
# and the same desktop viewer as the candidate. Never switch the user's tree.
set -euo pipefail
ref=89452586d010fca06e693352868a8dd515c7f5df
tmp=$(mktemp -d "${TMPDIR:-/tmp}/larity-adaptive-XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
git archive "$ref" apps/realtime/src apps/control/src packages tsconfig.json package.json |
  tar -xf - -C "$tmp"
mkdir -p "$tmp/node_modules/@larity" "$tmp/scripts/verification/alerts"
for dep in node_modules/*; do
  case "$dep" in node_modules/meeting-mode|node_modules/@larity) continue;; esac
  ln -s "$PWD/$dep" "$tmp/$dep"
done
for pkg in "$tmp"/packages/*; do
  if [[ ${pkg##*/} == meeting-mode ]]; then
    ln -s "$pkg" "$tmp/node_modules/meeting-mode"
  else
    ln -s "$pkg" "$tmp/node_modules/@larity/${pkg##*/}"
  fi
done
for file in browser.js display.js english.js speech-fixture.js; do
  ln -s "$PWD/scripts/verification/alerts/$file" "$tmp/scripts/verification/alerts/$file"
done
# The reference schema predates analysis checkpoints. Only add telemetry,
# preserving the original model, prompt, timing, analysis and publication.
sed '/^          analysis: true,/d' scripts/verification/alerts/speech-live.js > "$tmp/scripts/verification/alerts/speech-live.js"
sed -i '
/const analysis = await decision;/a\      if (runAnalysis) { incrementCounter("pipeline.live_decision_requests_total"); incrementCounter("pipeline.live_decision_input_tokens_total", analysis.promptTokens); incrementCounter("pipeline.live_decision_output_tokens_total", analysis.completionTokens); }
/return this.tier2.classify(input, sessionId).then((outcome) => {/a\      incrementCounter("pipeline.live_classifier_requests_total"); if (outcome.isFallback) incrementCounter("pipeline.live_classifier_degraded_total"); incrementCounter("pipeline.live_classifier_input_tokens_total",outcome.promptTokens ?? 0); incrementCounter("pipeline.live_classifier_output_tokens_total",outcome.completionTokens ?? 0);
' "$tmp/packages/meeting-mode/src/analysis/engine.ts"
export LIVE_ALERT_MODE=baseline DEEPGRAM_STREAM_LANGUAGE=multi REPLAY_REFERENCE="$ref"
if [[ ${2:-} == --meeting ]]; then
  timeout -k 10 3680 bun "$tmp/scripts/verification/alerts/speech-live.js" "$1" --meeting "${3:?Pass approved SHA-256}"
else
  timeout -k 10 205 bun "$tmp/scripts/verification/alerts/speech-live.js" "$1"
fi
