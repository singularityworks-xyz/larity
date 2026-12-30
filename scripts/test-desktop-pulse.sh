#!/usr/bin/env bash
# Private server with no physical sinks or sources. Run as a regular Linux user.
set -euo pipefail
fixture="$(mktemp -d /tmp/larity-pulse.XXXXXXXX)"
export XDG_RUNTIME_DIR="$fixture"
export PULSE_SERVER="unix:$fixture/native"
pulseaudio -n --daemonize=no --exit-idle-time=-1 --use-pid-file=no \
  --load="module-native-protocol-unix socket=$fixture/native" \
  --load="module-null-sink sink_name=larity_fixture rate=16000 channels=1" \
  >"$fixture/log" 2>&1 &
server=$!
cleanup() {
  kill "$server" 2>/dev/null || true
  wait "$server" || true
  rm -r -- "$fixture"
}
trap cleanup EXIT
for _ in {1..50}; do
  if pactl info >/dev/null 2>&1; then break; fi
  sleep 0.1
done
if ! pactl info >/dev/null; then cat "$fixture/log"; exit 1; fi
if [[ $# -gt 0 ]]; then
  "$@" pulse_null_sink_receives_pcm --ignored
else
  cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib pulse_null_sink_receives_pcm -- --ignored
fi
