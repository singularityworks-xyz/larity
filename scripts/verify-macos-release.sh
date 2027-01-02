#!/usr/bin/env bash
# Called only by the signed macOS release job, from the repository root.
set -euo pipefail
: "${APPLE_TEAM_ID:?Missing Apple developer team}"
: "${RUNNER_TEMP:?Missing temporary directory}"
bundle=apps/desktop/src-tauri/target/release/bundle
built="$bundle/macos/larity.app"
shopt -s nullglob
images=("$bundle"/dmg/*.dmg)
if (( ${#images[@]} != 1 )); then
  echo "Expected exactly one release disk image" >&2
  exit 1
fi
image="${images[0]}"
work="$(mktemp -d "$RUNNER_TEMP/larity-release.XXXXXXXX")"
installed="$work/larity.app"
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -r -- "$work"
}
trap cleanup EXIT

verify_distributor() {
  codesign --verify --strict --verbose=2 "$1"
  codesign -dv --verbose=4 "$1" 2>"$work/signature"
  grep -Fx "TeamIdentifier=$APPLE_TEAM_ID" "$work/signature"
  grep -F 'Authority=Developer ID Application:' "$work/signature"
  grep -E '^Timestamp=' "$work/signature"
}

verify_application() {
  verify_distributor "$1"
  grep -E '^CodeDirectory .*flags=.*[(,]runtime[),]' "$work/signature"
  codesign --verify --deep --strict "$1"
  codesign -d --entitlements - --xml "$1" >"$work/entitlements.plist"
  test "$(/usr/libexec/PlistBuddy -c "Print :com.apple.security.device.audio-input" "$work/entitlements.plist")" = true
  xcrun stapler validate "$1"
  spctl --assess --type execute "$1"
}

verify_application "$built"
verify_distributor "$image"
# An app ticket and a ticket for its final distribution container are distinct.
if ! xcrun stapler validate "$image"; then
  xcrun notarytool submit "$image" --wait --output-format json \
    --apple-id "${APPLE_ID:?Missing Apple ID}" --team-id "$APPLE_TEAM_ID" \
    --password "${APPLE_PASSWORD:?Missing app-specific password}" >"$work/submission.json"
  plutil -extract id raw "$work/submission.json"
  test "$(plutil -extract status raw "$work/submission.json")" = Accepted
  xcrun stapler staple "$image"
fi
xcrun stapler validate "$image"
verify_distributor "$image"
spctl --assess --type open --context context:primary-signature "$image"
bash scripts/test-desktop-macos.sh "$image" "$built" "$installed"
verify_application "$installed"
"$installed/Contents/MacOS/larity" &
pid=$!
sleep 6
kill -0 "$pid"
