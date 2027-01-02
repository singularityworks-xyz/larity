# Larity Desktop audit · 30 December 2026

See the [implementation and verification report](DESKTOP_VALIDATION.md) for current results and pending release checks. This audit preserves the original findings.

**Decision** Keep Tauri 2.13.x and Rust 2024 as the only native app stack. Keep React and Vite in the WebView. Use Bun for development and builds. Prioritize macOS while making Windows and Linux release gates. No second runtime or UI rewrite is justified by the evidence.

**Release assessment** The current code passes local checks but three-platform usability is unverified. Resolve the P0 findings before treating meeting capture as dependable. P1 denotes user-visible correctness or operational risks to fix before broad distribution. P2 requires profiling or routine cleanup. These are priorities for this product, not vulnerability scores.

## What was verified

The scope covers the tracked desktop source, manifests, locks, app configuration, local packaging and relevant CI and release scripts. Paths start at `apps/desktop` unless marked as repository paths. Short frontend paths are relative to `src`, with live, setup, review and overlay under `src/features/meetings`. Short native paths are relative to `src-tauri/src`. Evidence comes from code inspection, registry metadata, local tests and isolated native builds. A code path that can fail is distinguished from a failure actually observed.

| Check | Result |
|---|---|
| Host | Darwin 27.2 arm64, Rust 1.101.0, installed Bun 1.4.5, repo pin 1.3.14 |
| Frontend | `bun run check-types`, `bun test ./src` (17 tests in four files), Biome check of src and Vite config passed |
| Vite production build | Passed using the configured production hostnames as build inputs. Main JS 882.07 kB (254.13 kB gzip), CSS 111.45 kB. Ineffective auth dynamic import and large chunk warnings. Local bundle sizes measure code volume, not launch time. |
| Current Rust | From src-tauri, `cargo fmt --check`, `cargo test --locked` (22 tests) and `cargo clippy --locked --all-targets -- -D warnings` passed. The test build emitted duplicate NSVisualEffectViewTagged linker symbols. |
| Upgrade experiment | Copied native sources, configuration, icons and lockfile outside the repo. Tauri 2.13.1 alone failed resolution. With webkit2gtk 3.1.0 all 22 Rust tests passed. Aligning window-vibrancy to 0.8.1 also passed 22 tests and a locked debug binary build without the original warning. |
| Outstanding | No physical capture, sign-in, server integration, device disconnect, GUI accessibility, power, soak, packaged install, signing or notarization tests were run. No Windows or Linux runtime or compile result was obtained. No production secrets or real meeting content were needed. This is not a full advisory scan. |

### Reproduce the migration in a disposable copy

1. In `src-tauri/Cargo.toml`, set **both** Tauri entries to `=2.13.1` for the experiment, preserving the macOS feature. Run `cargo update -p tauri --precise 2.13.1`. The existing Linux webkit2gtk 2.0.2 binds gdk-sys 0.18 while Tauri now pulls 0.19. Cargo rejects two packages linking gdk-3 even on macOS.
2. Change the Linux **Rust crate** webkit2gtk to version 3, preserving v2_40. Repeat the update. It resolved webkit2gtk 3.1.0, gtk 0.19.0, tauri-build 2.8.1 and wry 0.58.2. Keep the distro WebKitGTK 4.1 packages. Recheck the Linux permission handler against the new bindings on Linux.
3. Align the direct window-vibrancy dependency with Tauri's 0.8.1 or replace direct calls with Tauri window effects after visual testing. Run `cargo test` to refresh the lock, then `cargo build --locked` and the baseline checks. Review the lock diff and verify one vibrancy version with `cargo tree -d`. The baseline linked 0.6.0 and 0.7.1. The first upgrade still included 0.7.1 and 0.8.1.
4. Separately update CLI/API and paired plugins, regenerate schemas, rebuild with locked dependencies and run all three native jobs. The experiment kept the original plugins and frontend. It did not exercise the packaged CLI or confirm the new plugin combinations. Use a tested 2.13.x range and checked-in lock for shipping.

[Tauri 2.13 migration context](https://v2.tauri.app/blog/tauri-2.13/) · [2.13.1 release](https://v2.tauri.app/release/tauri/v2.13.1/). The new Rust minimum is 1.92. CI's 1.93.1 satisfies that floor, but should run the entire updated dependency graph.

## P0 · Protect meeting integrity and access

| Evidence | Consequence and change | Regression test |
|---|---|---|
| **01. False system-audio success** in `src/features/onboarding/onboarding-page.tsx:79–91`. The callback sets granted without calling a backend. Microphone checks use browser getUserMedia while meetings use CPAL. | Users can start without remote voices. Add an explicit, user-initiated native preflight for both sources. Separate denied, unsupported, starting, receiving silent frames, receiving signal, failed and mic-only states. Stop the probe before joining. | Deny each source separately, grant after denial, test a silent device, play a known signal, verify the two tracks independently. Never upload preflight samples. |
| **02. Stop returns before audio finishes** in `src-tauri/src/lib.rs:269–294`, `audio/mixer.rs:144–199`, `live/capture/use-audio-capture.ts:116–130`. A detached task drops the handles, the mixer sends asynchronously and JS clears its channel. | Late frames may miss JS drain. Stop input, join workers off the async executor, define tail padding for resampler and partial frames, drain the mixer and acknowledge a last sequence per channel before detaching. Report dropped frames separately. | End with a known pulse, inject slow IPC and repeated stop/start. Compare captured, queued, accepted and acknowledged sequences, including a sub-512-sample tail. |
| **03. End failure disappears** in `live/meeting-page.tsx:263–300`, `live/session/use-meeting-connection.ts:78–85`, `live/capture/audio-streaming.ts:420–468`, `components/title-bar.tsx:29–34`. A failed drain still proceeds to end, finally navigates away, unmount resets replay and window close lacks a common shutdown path. | Establish one idempotent native session owner. On drain timeout persist a clear incomplete outcome and offer retry or explicit discard. Handle native close, quit, navigation, sign-out, overlay End and WebView loss. Stop hardware promptly even if offline. | Simulate offline end, a lost final ACK, failed HTTP end, double End and closing the main window while overlay remains. No false success, orphan mic or duplicate end. |
| **04. Capture lifetime depends on renders** in `live/meeting-page.tsx:100–140` and `live/session/use-meeting-connection.ts:42–105`. Missing route state makes startedAt fall back to Date.now() each render. Effect dependencies include this timestamp, name, presentation metadata and device-dependent callbacks. Cleanup disconnects and resets audio. | A restored route or metadata update can restart the session. Resolve role, meeting ID and start time once per session. Key capture to the session and explicit commands. Update names and overlay content independently. | Direct entry without state, rename, delayed account data, rapid navigation, StrictMode remount and device selection while paused must not unexpectedly restart capture or reset sequence numbers. |
| **05. OAuth dispatch** in `src-tauri/tauri.conf.json`, `Info.plist`, `src-tauri/src/lib.rs:458–475`, `src/lib/auth-deeplink.ts`. No bundled scheme declaration, ignored runtime registration result, default-only single-instance features, event-only listener and pending state in sessionStorage. | macOS runtime registration is unsupported in the installed plugin. Configure the bundled larity scheme, enable deep-link forwarding for second instances, register the single-instance plugin first, consume startup URLs and subsequent events exactly once. Persist a bounded transaction or offer a clean restart after app exit. | Test installed app closed, minimized and focused on each OS, both providers, expired/cancelled returns and duplicate callbacks. Confirm normal email login still works. |
| **06. Release origin mismatch** in repo `scripts/release-config.mjs`, `src-tauri/capabilities/`, `src/lib/{api,auth-client,env}.ts`. Release generation rewrites CSP only. HTTP plugin scopes hardcode larity-api.aamn.dev and localhost. CI defaults use control.larity.app. | A valid alternate production origin can build yet be denied by plugin HTTP. Generate exact CSP and HTTP scopes from one validated config for both windows. Remove local origins from shipped permissions, use a separate dev config for local HTTP and WS. | Build with two controlled origins. Check login, API, health, notifications, overlay mapping, media and realtime for each. Fail CI on mismatched scopes. Actual release secret values were not inspected. |

References for callback behavior are the [deep-link guide](https://v2.tauri.app/plugin/deep-linking/) and [startup URL API](https://v2.tauri.app/reference/javascript/deep-link/). The installed 2.4.9 plugin also explicitly documents the macOS runtime limitation.

## P1 · Platform-specific work

### macOS first

- **07. Capture target and interruptions.** `src-tauri/src/audio/macos_capture.rs:14–56` selects the first display, excludes this process, requests mono 48 kHz and reads the first audio buffer as Float32. Keep self-exclusion. Validate negotiated format and sample count, handle stream failure and rebuild after display removal, wake or changed default audio. Explain that display-wide audio can include unrelated apps. Offer a narrower source where supported. Verify no video is stored. See [Apple ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit).
- **08. Permissions and distribution.** Inspect the signed app's merged Info.plist and entitlements, including all three description keys, microphone entitlement and URL scheme. Keep the bundle identifier stable across upgrade tests. Provide separate recovery instructions for microphone and system capture. Choose a minimum OS from actual capture, Swift runtime and WebView tests and set minimumSystemVersion explicitly. Validate transparent overlay behavior with the Cargo private-API feature and the app config together. Keep a solid-window fallback.
- **09. Native usability.** `components/title-bar.tsx` implements right-side Windows-style controls everywhere. Prefer macOS window conventions and ensure Cmd-W, Cmd-Q, Cmd-M, app reactivation and closing the last window behave predictably during recording. `lib.rs:370–390` focuses the overlay at load. Show it without stealing typing focus from the call. Test Spaces, full screen, Retina, external displays and screen sharing.
- **10. Distribution coverage.** The macOS release job already signs and verifies the app, checks microphone entitlement, stapling and Gatekeeper, then verifies the disk image. Add an install/launch test from the actual downloaded DMG, verify its distribution signature and check binary architectures. The single native runner does not establish Intel compatibility. Ship and test a second architecture or explicitly declare the supported one.

### Windows

- **11. WASAPI loopback.** `audio/engine.rs:438–495` opens the default output through CPAL with input/output config fallback. Only F32 and I16 are accepted. Test shared mode, other mix formats, 44.1/48 kHz, surround downmix, changing default output, exclusive-mode contention and headset reconnect. Show the endpoint actually in use and distinguish unavailable from silent. Keep mic-only fallback visible.
- **12. WebView2 and installers.** Preserve asynchronous window creation and the app URL path in `lib.rs:337–379`. Verify WebView2 installation on a clean machine, MSI and NSIS upgrade/uninstall, Authenticode and timestamps, protocol dispatch to an existing instance, focus restoration, snap, keyboard controls and mixed 100/150/200% DPI. Exercise Windows privacy controls with a non-admin account.

### Linux

- **13. Recorder availability and health.** `audio/linux_capture.rs:7–94` launches parec and tries pw-record only when spawn fails. A child that immediately exits still yields a handle, stderr is discarded and EOF only logs. Neither PKGBUILD nor default.nix declares these helpers. Verify a real monitor source, raw PCM and first frame with a deadline, monitor child exit, surface bounded diagnostics and select the second backend on startup failure. Check the PipeWire target and raw output independently of Pulse conventions. Prefer a native Rust-controlled PipeWire backend after parity tests. Until then declare the helpers and wrap PATH on Nix.
- **14. Permissions and graphics.** The WebKitGTK permission decision in `lib.rs:124–180` covers browser requests only. CPAL and external helpers use separate paths. Align the user-facing consent state and reset behavior. Test X11, GNOME Wayland and KDE Wayland, including software rendering and a restricted render node. `src-tauri/src/main.rs` currently checks node presence only. Provide a docked panel when positioning, blur or always-on-top is unavailable.
- **15. Linux packaging.** Exercise deb, rpm, AppImage, Arch and Nix on clean hosts. The Arch AppImage script removes packageManager and uses rolling Bun/Rust, while other jobs pin versions. Pin a reproducible build environment and verify oldest supported glibc. Evaluate Tauri 2.13's Pacman bundle against the current repackaged deb. Resolve the MIT versus Proprietary metadata discrepancy in default.nix and PKGBUILD with the project owner. Verify the Nix hash in an actual build and reconcile its 0.1.20 with desktop 0.1.0 before publishing.

## P1 · Shared desktop behavior

In this section, live, overlay, setup and review are under `src/features/meetings`. Native audio paths start at `src-tauri/src/audio`.

| ID | Finding and evidence | Correction and acceptance criterion |
|---|---|---|
| 16 | The system selector in `live/meeting-page.tsx:670–705` lists the same input devices as the microphone. `engine.rs:210–235,305–338` ignores _sys_device_id and silently falls back from a missing mic. | Remove unsupported selectors. On Windows list and honor render endpoints. On macOS describe ScreenCaptureKit scope. On Linux show the actual monitor. Require confirmation when a chosen input disappears. |
| 17 | `engine.rs:351–362` logs stream errors. `lib.rs:258–327` derives status from initial handles and may report a backend even for participants without system capture. Ring drops appear at worker exit. | Emit per-source state, last frame time, actual device, queue depth, samples lost, IPC failures, reconnect state and last ACK. Provide a persistent degraded banner with retry. Test unplug, sleep and permission revocation mid-call. |
| 18 | `src/features/settings/settings-page.tsx:274–365` stops capture on unmount without testing ownership, accepts “already running” and may leave a started mic active after VAD failure. Native capture and VAD are global. | Use explicit meeting and test owners with generation IDs. Only the owner stops its resources. Roll back partial startup. Test switching between settings and a meeting during pending permission and failed VAD initialization. |
| 19 | `ring.rs:16–103` shares a custom unsafe Sync ring through Arc. Its safe API permits multiple writers/readers despite its single-producer/consumer invariant and borrows the complete underlying buffer. | Prefer an established bounded SPSC queue with separate non-cloneable producer and consumer handles. Preserve the no-allocation callback and explicit overflow accounting. Review aliasing and test concurrent rollover/overflow with Miri-compatible isolated tests. No runtime corruption was observed. |
| 20 | `processor.rs:65–105` averages incomplete channel groups independently. A worker quantum of 8192 samples can split a 6-channel sample group. Worker-time timestamps are wall clock values, including during backlog. | Retain partial groups, drop whole frames on overflow and derive stream time from a monotonic sample cursor anchored to meeting time. Test stereo, six channels, unequal chunk boundaries, clock correction and drift over four hours. |
| 21 | `live/capture/audio-streaming.ts:145–190,285–322,376–406` keeps bounded replay and jittered retries, but resets retries immediately at open, offers no automatic recovery on unexpected normal close and caps pending frames around 30 seconds for dual audio. | Specify server close semantics, retry after stable handshake, preserve outstanding data under connection flapping and publish gaps. Exercise offline periods below and above capacity plus delayed and duplicate ACKs. Never promise lossless offline recording without durable storage. |
| 22 | `overlay/overlay-shell.tsx:59–74` emits overlay:expand with no consumer in desktop source. End sets busy without an acknowledgement timeout. `overlay/window.ts` places client, title and identity in a URL. | Restore and focus main through Rust, validate session and implement a ready/snapshot handshake. Pass only opaque session references through routes. Verify Expand when minimized, delayed overlay load, failed End and re-opening a closed overlay. |
| 23 | `live/meeting-sidebar.tsx:125–197` saves notes by sessionId. `review/review-tabs.tsx:609–619` reads by meetingId. Save failure is silent. Sidebar and overlay pass sessionId into meetingId for speaker mapping while the main page uses meetingId. | Use distinct ID types, a canonical account/meeting key and migration for existing session notes. Confirm mapping API compatibility. Expose unsaved state, flush edits or ask before exit, and test two sessions for one meeting plus storage failure. |
| 24 | `src/features/clients/detail-page.tsx:352–357` links every non-ended meeting to /meeting/{meeting.id}. Live expects sessionId and defaults to participant without route state. | Route scheduled meetings to setup. Resolve live session, role and access before opening devices, including restored routes and expired invitations. Verify join, host rejoin, waiting room and review from each entry point. |
| 25 | `setup/start-page.tsx:59–90` mixes a UTC date with local time. Adding an hour can cross midnight independently of the date. | Derive date and time from one local instant and convert to UTC on submission only. Test 23:30, UTC+05:30, UTC−08:00, DST gaps and repeat hours. |
| 26 | `src/lib/session-token.ts` persists credentials in localStorage. `src/lib/auth-deeplink.ts` checks pending expiry and URL shape but has no per-attempt binding in this client. `src/hooks/use-notifications.ts` puts a token in a socket URL. | Keep long-lived secrets behind Rust using macOS Keychain, Windows Credential Manager and Linux Secret Service with an explicit unavailable-store fallback. Coordinate one-time callback exchange and short-lived socket tickets with existing services. Redact URLs and errors. Test cancellation, logout, restart and expiry. |
| 27 | `src/lib/auth-client.ts` can supply a bearer token while `src/lib/api.ts` relies on cookies unless headers are provided. Route guards short-circuit on token presence. `src/app.tsx` clears the token but leaves shared queries such as home and clients in a 30-second cache. | Unify session hydration and 401 handling. Cancel in-flight requests, reset both windows and clear or scope caches at logout or org switch. Test two accounts on one machine, offline restart and session revocation. Validate access through real API responses. |
| 28 | `src/lib/api.ts` always parses JSON, lacks a default deadline and conflates malformed, empty and transport responses. Notifications have no reconnect. Health uses WebView fetch while API uses plugin HTTP. | Add typed transport errors, abort signals, explicit empty-response rules, retry only safe requests and reconcile notifications on resume. Validate notification support in installed apps and provide an in-app fallback. Test timeouts, no network, 204, non-JSON and resume. |
| 29 | `src-tauri/capabilities/default.json` grants both windows opener and HTTP, and main can create WebViews directly despite a native overlay command. `lib.rs` registers global commands including meeting detection, which reads process arguments but has no desktop caller. | Inventory callers, restrict sensitive commands to intended windows and session owners, minimize grant scope, remove unused process inspection and greet, limit overlay creation to its own route. Preserve existing device-ID redaction and keep content out of diagnostic exports. |

## P2 · Performance and maintainability

1. **Measure before moving transport.** Preserve Rust CPAL, ScreenCaptureKit, Rubato, Silero-style VAD, bounded mixing and binary Tauri channels. The current path is already binary. At 512 samples per 16 kHz frame on two channels it produces 62.5 messages per second on average. With a 13-byte header and 1,024-byte PCM payload that is about 64.8 kB/s before transport overhead. Throughput alone does not demonstrate an IPC bottleneck. [Tauri channel API](https://v2.tauri.app/reference/javascript/api/namespacecore/)
2. **Prototype a Rust session service.** Extract capture, transport and session state behind typed interfaces. Keep control and low-rate presentation events in React. Compare native Tokio transport against the fixed existing pipeline under identical conditions. Maintain per-channel sequence, capture restart offsets, first anchor, auth, backpressure, replay, ACK and audio_end semantics with shared golden fixtures. Use one uploader at a time and retain a rollback switch. If crash recovery is required, define retention, consent, account separation, quotas and removal before writing any audio to disk.
3. **Reduce work under pressure.** The processor drains into an intermediate Vec and the VAD path clones frames and builds more vectors. The JS replay queue decodes each retained packet on each ACK. Profile allocation rates, then reuse buffers and keep per-channel ACK queues with sequence metadata. Test speech accuracy and downsampling artifacts before replacing the resampler.
4. **Reduce WebView startup work.** `src/main.tsx` eagerly imports the full route tree for the main and overlay windows. Use lazy routes and an independent overlay bootstrap. Remove the ineffective auth split. The 2.5 MB public banner is used on home, waiting and review. Resize/compress it and audit the 11 imported font styles. Compare time to interactive, first overlay paint and resident memory. Local gzip estimates do not equal installed bytes.
5. **Control sustained rendering.** `live/transcript-stream.tsx:168–180,357–461` filters and renders all matching rows. Window long transcripts while preserving focus, selection, evidence jumps and follow-tail behavior. Batch partials. `overlay/voice-gradient.tsx:105–125` continues scheduling idle animation. Pause when invisible or motion is reduced. Prefer a static idle frame. Stop unnecessary home polling while hidden and avoid overlapping health requests.
6. **Accessibility and layouts.** Preserve existing focus styles and accessible button labels. Extend reduced motion beyond meeting CSS to canvas, smooth scroll and Motion. Test 640×480 main and 320×360 overlay minimums, 200% text zoom, keyboard-only scheduling, focus restoration, escape handling, high contrast and screen readers. Announce final transcript changes selectively. Avoid reading every partial. Resolve the intro profile's 380 px request against the 640 px minimum in `src/lib/window.ts`.
7. **Simplify boundaries.** Split home (1,170 lines), settings (834), streaming (758), meeting page (750) and review tabs (700) by independently testable responsibilities. Move MeetingAnalysis types from the DB package to contracts. Generate or contract-test IPC types, especially the home device shape versus AudioDevice. Remove unused `audio/engine_test.rs`, a disconnected type probe. Verify unused direct base64, thiserror, @larity/infra and opener references before removal. Narrow Tokio full features after checking every target.

## Dependency inventory

The following is a registry snapshot, not a bulk install list. Native versions come from Cargo.lock and non-yanked stable releases in the [crates.io index](https://index.crates.io/). JS values come from the installed workspace and latest tags in the [npm registry](https://registry.npmjs.org/). Multiple Rust versions can be transitive. Workspace packages are local. No claim of compatibility is implied beyond the experiment above.

- **First batch** · Tauri, webkit2gtk, tauri-build and window-vibrancy as tested. Update JS API and CLI alongside native plugin pairs in small changes. Test permission schema, protocols and plugin HTTP each time.
- **Second batch** · Bun 1.5, types and build tooling. A temporary official macOS arm64 Bun 1.5.0 binary passed all 17 tests, the existing tsc script and bun check (110 files) with the current installed dependencies. This did not verify a clean install or other workspaces. Keep tsc and Biome until parity is established. Align local, CI and release pins in a separately reviewed repo-wide change. [Bun release notes](https://bun.com/blog/release-notes/bun-v1.5.0)
- **Third batch** · Patch compatible UI, auth and runtime dependencies with route and session tests. Pair React with React DOM and their types. Coordinate Better Auth with server compatibility.
- **Isolate separately** · CPAL, ScreenCaptureKit and Rubato each need a dedicated audio comparison, compiler and minimum OS review. Keep the VAD/ORT pair pinned until installed-app model startup is tested. Treat Motion and Fontsource major updates as optional. Do not jump to the latest window-vibrancy if it reintroduces duplicate linkage.

| Dependency | Installed or locked | Registry candidate |
|---|---|---|
| `@fontsource/geist-mono` | 5.2.8 | 6.0.1 |
| `@fontsource/geist-sans` | 5.2.5 | 6.0.1 |
| `@fontsource/manrope` | 5.2.8 | 6.0.0 |
| `@fontsource/share-tech-mono` | 5.2.7 | 6.0.0 |
| `@tailwindcss/vite` | 4.3.1 | 4.3.5 |
| `@tanstack/react-query` | 5.101.1 | 5.109.0 |
| `@tauri-apps/api` | 2.11.1 | 2.13.0 |
| `@tauri-apps/cli` | 2.11.3 | 2.13.1 |
| `@tauri-apps/plugin-deep-link` | 2.4.9 | 2.6.3 |
| `@tauri-apps/plugin-http` | 2.5.9 | 2.10.0 |
| `@tauri-apps/plugin-opener` | 2.5.4 | 2.7.3 |
| `@types/bun` | 1.3.14 | 1.5.0 |
| `@types/node` | 26.0.1 | 26.6.12 |
| `@types/react` | 19.2.17 | 19.3.4 |
| `@types/react-dom` | 19.2.3 | 19.3.0 |
| `@vitejs/plugin-react` | 6.0.3 | 6.4.0 |
| `base64` | 0.21.7,0.22.1 | 0.23.1 |
| `better-auth` | 1.7.26 | 1.7.32 |
| `byteorder` | 1.5.0 | 1.5.1 |
| `cpal` | 0.17.3 | 0.18.2 |
| `lucide-react` | 1.21.0 | 1.97.0 |
| `motion` | 12.42.0 | 15.0.3 |
| `pino` | 10.3.1 | 10.4.0 |
| `react` | 19.2.7 | 19.3.1 |
| `react-dom` | 19.2.7 | 19.3.1 |
| `react-router-dom` | 7.18.0 | 7.18.8 |
| `rfd` | 0.17.2 | 0.18.0 |
| `rubato` | 0.14.1 | 5.2.0 |
| `screencapturekit` | 1.5.4 | 12.0.2 |
| `serde` | 1.0.228 | 1.0.230 |
| `serde_json` | 1.0.150 | 1.0.157 |
| `tailwindcss` | 4.3.1 | 4.3.5 |
| `tauri` | 2.11.3 | 2.13.1 |
| `tauri-build` | 2.6.3 | 2.8.1 |
| `tauri-plugin-deep-link` | 2.4.9 | 2.6.3 |
| `tauri-plugin-http` | 2.5.9 | 2.10.0 |
| `tauri-plugin-opener` | 2.5.4 | 2.7.3 |
| `tauri-plugin-single-instance` | 2.4.3 | 2.5.5 |
| `thiserror` | 1.0.69,2.0.18 | 2.0.27 |
| `tokio` | 1.52.3 | 1.55.1 |
| `vite` | 8.1.0 | 8.4.6 |
| `voice_activity_detector` | 0.2.1 | 0.2.1 |
| `webkit2gtk` | 2.0.2 | 3.1.0 |
| `window-vibrancy` | 0.6.0,0.7.1 | 0.9.0 |
| `zod` | 4.4.3 | 4.6.7 |

## Verification and release plan

The existing CI runs Rust checks on Linux, the audio subset on macOS and Windows, and repository-wide Bun tests. Release automation already builds all three platforms. Keep these checks and extend them as follows.

| Stage | What to execute | Evidence required |
|---|---|---|
| Pull request | Full locked tests and Clippy on all three OSes, type check, frontend tests, production build and app build using synthetic endpoints | Record exact versions, architecture, bundle size, permission scope consistency and lock diffs. Include an offline fixture for the session lifecycle and the overlay. |
| macOS first | Signed install and upgrade on Apple Silicon, minimum supported and current OS. Add Intel hardware if offered. Run VoiceOver, Bluetooth, USB, built-in mic, screen sharing, wake, full screen and hotplug cases. | Verify both audio tracks and independent permission recovery. Document time to first frame and title/overlay behavior. |
| Windows | Clean Windows 11 x64 with WebView2, both installers, headset route change, Narrator, minimize/restore and mixed DPI | Verify real WASAPI output, microphone, callbacks and application recovery on a standard user account. |
| Linux | Ubuntu LTS, Fedora and Arch, clean package install, PipeWire with and without Pulse compatibility, X11 and Wayland. Verify Nix separately. | Document actual recorder and dependencies, overlay fallback, missing-helper state and device recovery. |
| Shared acceptance | New user, login/register, org and client flows, schedule/join/rejoin, notes, speaker mapping, overlay, End, review, sign out and second user | Use two different IDs for session and meeting. Confirm saved notes appear, overlay actions work, account data stays separate and no devices remain active after exit. |
| Performance | Release builds with identical synthetic mic/system signals, 10 cold launches, idle, 30-minute active call and four-hour soak. Repeat with minimized UI, CPU load, delayed ACK, 10/45-second network outages and wake. | Record median and p95 startup/overlay latency, CPU, memory across all app processes, energy, frame time, timestamp drift, sequence gaps and end-to-ACK time. Track within each OS and hardware class. |

**Proposed release criteria.** No unexplained gaps on a healthy connection. No silent loss under faults. A denied source must never show granted. End must either be acknowledged or visibly incomplete and recoverable according to the selected policy. No lingering capture after exit. No previous account content after switching users. Compare performance against a measured baseline before setting numeric budgets. CI without audio hardware cannot certify these conditions.

**Suggested sequence.** Land the tested dependency combination and OS build matrix first. Fix registration, scopes, preflight and shutdown next. Then address session restoration, device changes, storage, overlay and packaging gaps. Profile release builds before selecting transport and UI optimizations. Maintain the same acceptance suite on Windows and Linux throughout macOS development.
