#!/usr/bin/env bash
# Always isolate desktop registrations from the developer's normal profile.
set -euo pipefail
profile="$(mktemp -d /tmp/larity-window.XXXXXXXX)"
export HOME="$profile" XDG_CONFIG_HOME="$profile/config" XDG_DATA_HOME="$profile/data"
export XDG_CACHE_HOME="$profile/cache" GDK_BACKEND=x11
export XDG_RUNTIME_DIR="$profile/runtime" XDG_SESSION_TYPE=x11
unset WAYLAND_DISPLAY
mkdir -m 700 "$XDG_RUNTIME_DIR"
"$1" &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  wait "$pid" || true
  rm -r -- "$profile"
}
trap cleanup EXIT
for _ in {1..40}; do
  kill -0 "$pid"
  if xwininfo -root -tree | grep -F '"Larity"' >/dev/null &&
      [[ "$(xdg-mime query default x-scheme-handler/larity)" == larity-handler.desktop ]]; then
    sleep 2
    kill -0 "$pid"
    exit 0
  fi
  sleep 0.5
done
echo "Expected a Larity window and registered larity URI handler" >&2
xwininfo -root -tree >&2 || true
printf 'Default larity URI handler: %s\n' "$(xdg-mime query default x-scheme-handler/larity)" >&2
exit 1
