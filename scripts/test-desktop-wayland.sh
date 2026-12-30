#!/usr/bin/env bash
# Start Weston inside Xvfb so the compositor has a virtual keyboard and
# pointer. Remove DISPLAY for the app so GTK cannot fall back to X11.
set -euo pipefail
runtime="$(mktemp -d /tmp/larity-wayland.XXXXXXXX)"
export XDG_RUNTIME_DIR="$runtime"
export WAYLAND_DISPLAY=wayland-larity
export GDK_BACKEND=wayland XDG_SESSION_TYPE=wayland
weston --no-config --backend=x11-backend.so --socket="$WAYLAND_DISPLAY" \
  --idle-time=0 --width=1280 --height=800 >"$runtime/weston.log" 2>&1 &
server=$!
unset DISPLAY
cleanup() {
  kill "$server" 2>/dev/null || true
  wait "$server" || true
  rm -r -- "$runtime"
}
trap cleanup EXIT
for _ in {1..100}; do
  if [[ -S "$runtime/$WAYLAND_DISPLAY" ]]; then
    node scripts/desktop-smoke/run.mjs
    exit 0
  fi
  sleep 0.1
done
cat "$runtime/weston.log"
exit 1
