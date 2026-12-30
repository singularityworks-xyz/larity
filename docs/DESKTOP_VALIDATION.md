# Desktop modernization verification

The [audit](DESKTOP_AUDIT.md) records the starting point. This report covers the changes through `176f3eb` on `desktop/tauri-modernization`. The app is ready for native acceptance testing. Signed distribution and three-platform usability remain unverified.

## Results on 30 December 2026

| Target | Observed result | Limits |
|---|---|---|
| Apple Silicon | 28 native tests, locked Clippy with warnings denied, formatting and unsigned Tauri app build passed. The 84.01 MiB debug bundle contains an arm64 executable, the original identifier, larity URL scheme, all three audio and screen permission strings and minimum macOS 13.0. | The Swift bridge targets macOS 13. Test that minimum on hardware. Debug size includes build metadata. |
| macOS release package | Built a 42.72 MiB arm64 app and 14.92 MiB DMG with release origins. Verified the disk image, mounted it read-only, copied the app, compared the executable and plist and checked the deployment target, URL scheme and permission strings. | No Developer ID identity was available. The production-identifier app was inspected without launching it alongside a running development instance. The signed release job separately checks the installed signature, hardened runtime, team, notarization, stapling, Gatekeeper and launch. |
| macOS WebView | The native WebView recovered from HTTP 503, retried a dropped sign-in request and reached device setup. A separate run timed out an unanswered session request, registered exactly once and recovered from an organization conflict. Both runs checked the blocked Continue button, fresh titles on two overlays and denial of overlay device access. | The runner injects a probe into a disposable build with a separate identifier. A loopback service simulates accounts without issuing credentials. No microphone permission, OAuth or external service is exercised. |
| Linux ARM64 | Debian 12, Rust 1.93.1, locked Clippy, 29 native tests and both isolated audio tests passed. The same sign-in recovery, device gate and overlay tests passed in WebKitGTK under Xvfb and nested Weston with X11 fallback disabled. | Weston used a virtual keyboard and pointer. The environment lacked an accessibility bus. Verify screen readers and real compositor behavior, especially overlay placement and focus. |
| Linux audio | The Rust monitor selector identified parec with a private PulseAudio server and pw-record with PulseAudio unavailable. Both read a known bipolar signal from a virtual output. The fallback passed three consecutive runs. | The PipeWire fixture uses WirePlumber 0.4. Both fixtures run in Linux CI. Verify physical routes, newer session managers and mid-call helper failure. |
| Linux packages | Built ARM64 debug deb and RPM packages. Installed the deb inside the build container and launched as an ordinary user. Both extracted payloads passed desktop entry validation and X11 startup with the larity URL handler. Verified the RPM digest and installed into a separate RPM root with dependency resolution and scripts disabled. | These were debug builds using reserved endpoints. Test release packages on clean x64 distributions, including native Fedora dependency resolution, upgrade and removal. |
| Windows x64 | Rust 1.93.1 Clippy checked all targets for x86_64-pc-windows-msvc from Linux. The resource build emitted a GNU compiler warning. | No MSVC executable was linked or run. The native Windows CI job must pass before release. |
| Frontend | Clean frozen install with scripts disabled, 38 desktop tests (136 assertions), type checking, production build and release configuration test passed on the repository's Bun 1.3.14. The same desktop tests and type check passed with Bun 1.4.5 and 1.5.0. Desktop lint passed for 129 files. Both CI and release workflows passed actionlint. | The shared toolchain remains on its repository pin. Bun is used for tooling. Tauri 2.13.1 and Rust are the native runtime. |
| Streaming | 900,000 synthetic packets with batched confirmations produced zero drops. A ten-second dual-source outage recovered. A 45-second outage exceeded the bounded queue and correctly failed completion. Rust loopback and frontend fixtures agreed on replay, sequence offsets and final counts after restart. | These are accelerated simulations. A wall-clock four-hour call, CPU load, wake and network drift still need measurement. |

On macOS 27.2.1, the hidden main WebView failed twice to recover from an unanswered session request within the 60-second test window. With background throttling disabled for the main window, the client closed the request after 20.17 seconds and completed the same recovery flow. The installed Wry backend applies this setting on macOS 14 and later. Test macOS 13 separately. Measure background energy costs and sustained minimized recording before release.

The original main JS bundle was 882 kB. The new HTML entry and its directly preloaded scripts total 400 kB for the main window and 250 kB for the overlay, before route chunks. The banner shrank from 2.5 MB to 271 KB. These are artifact measurements. Route chunks and runtime imports can add to those totals. Profile energy, memory and real call latency separately on each OS.

## Apple Silicon launch measurements

Ten consecutive processes launched from the same installed test DMG payload on macOS 27.2.1. All ten recovered from a simulated 503, handled a dropped login request and opened both overlays. The registration and stalled-request case passed separately. The release build used a disposable identifier, an injected WebView probe and loopback endpoints. OS caches were retained. The runner measured elapsed time between events received by the local test service, including probe overhead.

| Interval | Median | p95 |
|---|---:|---:|
| Process launch to first script report | 259 ms | 802 ms |
| Process launch to retry UI after simulated 503 | 273 ms | 816 ms |
| First overlay request to verified title, controls and denied device access | 102 ms | 105 ms |
| Reopened overlay with a different title, same checks | 79.5 ms | 88 ms |

With ten samples the nearest-rank p95 is the maximum. The first process was the slowest to start. These numbers describe this fixture only. Measure cold launches and time to a usable signed-in workspace separately with real services.

## Desktop OAuth release blocker

An in-memory Better Auth 1.7.26 session with the bearer plugin returned a signed cookie matching the bearer response. The decoded signature included Base64 padding. The [control callback](../apps/control/src/lib/auth.ts) excludes padding, plus and slash in its token filter, so it can drop the credential before redirecting. The desktop accepts correctly encoded signed cookies, verifies the session against the returned credential and discards late responses after logout or another sign-in. These client checks cannot restore a missing credential.

The control service was left unchanged. Coordinate a server fix and run a contract test through the actual redirect hook before enabling Google or GitHub sign-in for release. Test both warm and cold launches. Prefer a single-use exchange bound to the initiating client for the long-term protocol.

## Audit coverage and remaining work

| Audit IDs | Changes in the branch | Acceptance still needed |
|---|---|---|
| 01, 04, 16, 18, 24 | Local native probes, organization setup recovery, session and ticket consistency checks, explicit capture and VAD owners, Windows output selection, macOS application filter and join routing | Test permission denial and regrant, host rejoin, stale invitations, selected-app exit, Bluetooth changes and VAD startup on installed apps. Hosts can rescan devices and explicitly replace an unavailable selection. Test with physical devices. |
| 02, 03, 17, 19–21 | Per-channel acknowledgement limits, queue and reconnect diagnostics, atomic ring storage, channel alignment, sample clocks, resampler tail, worker shutdown, final IPC count, sticky loss reporting and guarded exit | Compare real tail pulses, sleep, forced WebView termination, long outages and server confirmation. The Rust uploader is test-only. Production meeting audio still uses the current WebSocket client. No audio is persisted locally for crash recovery. |
| 05, 06, 26–29 | Bound OAuth attempts, bundled callback, release scopes, OS credential vault, header-based native notifications, API error handling, cache invalidation, removal of process inspection and narrower overlay grants | Check both providers, cold and warm callbacks, real vault prompts, unavailable Secret Service, logout, revocation and a second account. The current callback can omit the credential as described above. A single-use exchange needs coordinated server work. |
| 07–10 | ScreenCaptureKit format checks, interruption reporting, app-specific filtering, macOS controls, quit routing, explicit OS floor and DMG copy/launch checks | Test full-screen Spaces, external displays, app isolation, signed install, notarization and upgrades. Only Apple Silicon was built locally. |
| 11–15 | PCM format expansion, render device selection, monitor startup and fallback, Linux package helpers, pinned Arch images and build tools, CI checks for all three OSes | Exercise native WebView2, WASAPI, MSI and NSIS, clean Linux installs, physical Wayland desktops, Fedora, Arch and Nix. Release automation substitutes the actual deb version and checksum. Confirm license metadata with the project owner. The Nix recipe conservatively marks the binary unfree. |
| 22–25 | Overlay bootstrap and state refresh, account and meeting scoped notes, mapping through the main window, local calendar rollover, DST validation and keyboard focus changes | Verify two sessions for one meeting. Old unowned notes remain untouched and are never assigned to a user automatically. Notes are local plaintext. Check keyboard-only use, screen readers, zoom and high contrast on each OS. |

Desktop builds use Vite 8.4.6, the React plugin 6.4.0 and Tailwind 4.3.5. A frozen install resolved Vite 8.1.0 for both web and mock. The main desktop app now depends on shared analysis contracts instead of the database and infrastructure packages. Existing server imports remain compatible. The mock app keeps its prior Tauri versions to avoid workspace hoisting changing its build. Larger audio dependency upgrades and a production uploader replacement require comparative device results before rollout.

## Reproduce local checks

Run from the repository root after installing the system prerequisites. Use a disposable checkout for a clean install. The example origins are reserved for build checks.

```sh
bun install --frozen-lockfile --ignore-scripts
bun test scripts/release-config.test.ts
# Node 24+ with a graphical session. On Linux prefix with xvfb-run -a.
node scripts/desktop-smoke/run.mjs
# macOS stalled request variant, using the actual authentication deadline
LARITY_SMOKE_STALL=1 LARITY_SMOKE_REGISTER=1 node scripts/desktop-smoke/run.mjs
# Apple Silicon, isolated DMG copied into a temporary folder
LARITY_SMOKE_DMG=1 LARITY_SMOKE_STALL=1 LARITY_SMOKE_REGISTER=1 node scripts/desktop-smoke/run.mjs
# Ten sequential launches of the installed test app
LARITY_SMOKE_DMG=1 LARITY_SMOKE_RUNS=10 node scripts/desktop-smoke/run.mjs
cd apps/desktop
bun test ./src
bun run check-types
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
VITE_CONTROL_URL=https://control.example.invalid VITE_WS_URL=wss://live.example.invalid bun run tauri build --debug --ci --no-bundle -- --locked
```

For the unsigned macOS bundle, replace `--no-bundle` with `--bundles app --no-sign`. On Linux, run the following as a regular user from the repository root after building the executable. The scripts isolate the audio server and the temporary desktop profile.

```sh
bash scripts/test-desktop-pulse.sh
dbus-run-session -- bash scripts/test-desktop-pipewire.sh
dbus-run-session -- xvfb-run -a bash scripts/test-desktop-wayland.sh
xvfb-run -a bash scripts/test-desktop-x11.sh apps/desktop/src-tauri/target/debug/larity
```


For package checks, build with `--bundles deb,rpm` in place of `--no-bundle`. Run `bash scripts/test-desktop-packages.sh apps/desktop/src-tauri/target/debug/bundle` from the root. The script needs dpkg-deb, RPM, bsdtar, desktop-file-utils, xdg-utils, Xvfb, xauth and xwininfo. It extracts both packages into a temporary directory. Release automation checks the release bundle directory before uploading.
