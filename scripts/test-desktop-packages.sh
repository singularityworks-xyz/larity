#!/usr/bin/env bash
# Inspect both Tauri package payloads without installing anything on the runner.
set -euo pipefail
bundle="$(realpath "${1:-apps/desktop/src-tauri/target/release/bundle}")"
shopt -s nullglob
deb=("$bundle"/deb/*.deb)
rpm=("$bundle"/rpm/*.rpm)
if (( ${#deb[@]} != 1 || ${#rpm[@]} != 1 )); then
  echo "Expected exactly one Debian package and one RPM" >&2
  exit 1
fi
fixture="$(mktemp -d /tmp/larity-packages.XXXXXXXX)"
trap 'rm -r -- "$fixture"' EXIT
dpkg-deb -f "${deb[0]}" Depends >"$fixture/dependencies"
for dep in libasound2 libdbus-1-3 xdg-utils desktop-file-utils 'pulseaudio-utils | pipewire-bin'; do
  grep -Fq -- "$dep" "$fixture/dependencies"
done
dpkg-deb -x "${deb[0]}" "$fixture/deb"
rpm -K "${rpm[0]}"
rpm -qp --requires "${rpm[0]}" >"$fixture/required"
for dep in libasound.so.2 libdbus-1.so.3 xdg-utils desktop-file-utils; do
  grep -Fq -- "$dep" "$fixture/required"
done
rpm -qp --recommends "${rpm[0]}" >"$fixture/recommended"
grep -Fx pulseaudio-utils "$fixture/recommended"
grep -Fx pipewire-utils "$fixture/recommended"
mkdir "$fixture/rpm"
bsdtar -xf "${rpm[0]}" -C "$fixture/rpm"
for format in deb rpm; do
  root="$fixture/$format/usr"
  test -x "$root/bin/larity"
  entry="$root/share/applications/larity.desktop"
  desktop-file-validate "$entry"
  grep -F 'x-scheme-handler/larity' "$entry"
  grep -E '^Exec=larity %[uU]' "$entry"
  xvfb-run -a bash scripts/test-desktop-x11.sh "$root/bin/larity"
done
