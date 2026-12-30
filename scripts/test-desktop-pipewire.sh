#!/usr/bin/env bash
# Run under dbus-run-session as a regular user with WirePlumber 0.4.
set -euo pipefail
fixture="$(mktemp -d /tmp/larity-pipewire.XXXXXXXX)"
export XDG_RUNTIME_DIR="$fixture" PIPEWIRE_RUNTIME_DIR="$fixture"
export XDG_CONFIG_HOME="$fixture/config" XDG_STATE_HOME="$fixture/state"
export PULSE_SERVER="unix:$fixture/unavailable"
unset PIPEWIRE_REMOTE PIPEWIRE_CONFIG_DIR PIPEWIRE_CONFIG_NAME WIREPLUMBER_CONFIG_DIR
pipewire >"$fixture/pw.log" 2>&1 &
server=$!
policy=""
cleanup() {
  if [[ -n "$policy" ]]; then
    kill "$policy" 2>/dev/null || true
    wait "$policy" || true
  fi
  kill "$server" 2>/dev/null || true
  wait "$server" || true
  rm -r -- "$fixture"
}
trap cleanup EXIT
for _ in {1..50}; do
  if [[ -S "$fixture/pipewire-0" ]]; then break; fi
  sleep 0.1
done
if [[ ! -S "$fixture/pipewire-0" ]]; then cat "$fixture/pw.log"; exit 1; fi
# Use the 0.4 policy and metadata modules without hardware discovery.
wireplumber --version | grep -q '0\.4\.'
config="$XDG_CONFIG_HOME/wireplumber"
mkdir -p "$config/main.lua.d" "$config/bluetooth.lua.d"
cat >"$config/main.lua.d/89-virtual-only.lua" <<'LUA'
alsa_monitor.enabled = false
v4l2_monitor.enabled = false
libcamera_monitor.enabled = false
LUA
echo 'bluez_monitor.enabled = false' >"$config/bluetooth.lua.d/89-virtual-only.lua"
wireplumber >"$fixture/wp.log" 2>&1 &
policy=$!
pw-cli create-node adapter '{ factory.name=support.null-audio-sink node.name=larity_null media.class=Audio/Sink object.linger=true audio.position=[ FL FR ] }'
for _ in {1..50}; do
  if wpctl inspect @DEFAULT_AUDIO_SINK@ 2>/dev/null | grep -q 'node.name = "larity_null"'; then
    cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib pipewire_fallback_receives_pcm -- --ignored
    exit 0
  fi
  sleep 0.1
done
cat "$fixture/pw.log" "$fixture/wp.log"
exit 1
