#!/usr/bin/env bash
# Copy the packaged app into a fresh directory without modifying /Applications.
# The release workflow separately verifies signatures, notarization and launch.
set -euo pipefail
image="${1:?Expected a DMG}"
built="${2:?Expected the original application bundle}"
installed="${3:?Expected a new destination ending in .app}"
[[ -f "$image" && -d "$built" && "$installed" == *.app ]]
if [[ -e "$installed" || -L "$installed" ]]; then
  echo "Install destination already exists" >&2
  exit 1
fi

hdiutil verify "$image"
mount_dir="$(mktemp -d)"
mounted=false
cleanup() {
  if [[ "$mounted" == true ]]; then
    hdiutil detach "$mount_dir"
  fi
  rmdir "$mount_dir"
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount_dir" "$image"
mounted=true
test -d "$mount_dir/larity.app"
test ! -L "$mount_dir/larity.app"
test "$(readlink "$mount_dir/Applications")" = /Applications
ditto "$mount_dir/larity.app" "$installed"
plist="$installed/Contents/Info.plist"
binary="$installed/Contents/MacOS/larity"
test -x "$binary"
cmp "$built/Contents/MacOS/larity" "$binary"
cmp "$built/Contents/Info.plist" "$plist"
lipo -verify_arch arm64 "$binary"
plutil -lint "$plist"
expected_id="${4:-com.itssingularity.larity}"
test "$(plutil -extract CFBundleIdentifier raw "$plist")" = "$expected_id"
test "$(plutil -extract CFBundleExecutable raw "$plist")" = larity
test "$(plutil -extract LSMinimumSystemVersion raw "$plist")" = 13.0
case "$expected_id" in
  com.itssingularity.larity)
    test "$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw "$plist")" = larity ;;
  com.larity.smoke.*)
    if plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw "$plist" >/dev/null 2>&1; then
      echo "Test bundle must not register any URL schemes" >&2
      exit 1
    fi ;;
  *) exit 1 ;;
esac
for key in NSMicrophoneUsageDescription NSAudioCaptureUsageDescription NSScreenCaptureUsageDescription; do
  test -n "$(plutil -extract "$key" raw "$plist")"
done
# A lower plist minimum cannot override a higher Mach-O deployment target.
otool -arch arm64 -l "$binary" | awk '
  $1 == "minos" { found = 1; if ($2 + 0 > 13.0) exit 1 }
  END { if (!found) exit 1 }
'
