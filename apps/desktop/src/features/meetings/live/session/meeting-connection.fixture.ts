import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { AudioStreamingClient } from "../capture/audio-streaming";

type Effect = () => undefined | (() => void);
const slots: { deps?: unknown[]; value?: unknown; stop?: () => void }[] = [];
let cursor = 0;
function slot() {
  const item = slots[cursor] ?? {};
  slots[cursor++] = item;
  return item;
}
function same(old: unknown[] | undefined, next: unknown[]) {
  return (
    old?.length === next.length && old.every((d, i) => Object.is(d, next[i]))
  );
}
function dispose() {
  for (const current of slots) {
    current.stop?.();
    current.stop = undefined;
    current.deps = undefined;
  }
}
mock.module("react", () => ({
  useEffect(fn: Effect, deps: unknown[]) {
    const current = slot();
    if (!same(current.deps, deps)) {
      current.stop?.();
      current.deps = deps;
      current.stop = fn() || undefined;
    }
  },
  useState(initial: unknown) {
    const current = slot();
    if (!("value" in current)) {
      current.value = initial;
    }
    return [
      current.value,
      (v: unknown) => {
        current.value = v;
      },
    ];
  },
  useEffectEvent(fn: unknown) {
    return fn;
  },
  useRef(initial: unknown) {
    const current = slot();
    current.value ??= { current: initial };
    return current.value;
  },
  useCallback(fn: unknown, deps: unknown[]) {
    const current = slot();
    if (!same(current.deps, deps)) {
      current.deps = deps;
      current.value = fn;
    }
    return current.value;
  },
}));
// Replay effect dependencies with a fake native singleton in this process.
const scenario = process.argv[2];
const stop = Promise.withResolvers<void>();
let active = false,
  overlap = false,
  connections = 0,
  closed = 0;
const devices: (string | null)[] = [];
mock.module("@tauri-apps/api/core", () => ({
  Channel: class {},
  async invoke(name: string, args?: { micDeviceId: string | null }) {
    if (name === "audio_capture_start") {
      overlap ||= active;
      active = true;
      devices.push(args?.micDeviceId ?? null);
    }
    if (name === "audio_capture_stop") {
      if (scenario === "replace") {
        await stop.promise;
      }
      active = false;
      return { sent: 0, incomplete: false };
    }
    return name === "audio_capture_status" ? { active } : [];
  },
}));
mock.module("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => undefined),
}));
mock.module("../../overlay/window", () => ({
  createOverlayWindow: () => Promise.resolve(),
  closeOverlayWindow: () => Promise.resolve(),
}));
mock.module("../capture/audio-streaming", () => ({
  parseRawAudioFrame: () => null,
}));
const { useAudioCapture: renderCapture } = await import(
  "../capture/use-audio-capture"
);
const { useMeetingConnection: renderConnection } = await import(
  "./use-meeting-connection"
);
const idle = () => new Promise<void>((resolve) => setImmediate(resolve));
const noop = () => undefined;
let connected = false;
const client = {
  connect() {
    if (!connected) {
      connections++;
      connected = true;
    }
  },
  disconnect() {
    if (connected) {
      closed++;
      connected = false;
    }
  },
  beginCapture: noop,
  getWarning: () => "",
} as unknown as AudioStreamingClient;
function render(
  sessionId = "room",
  allowNameCustomization = true,
  configuredName: string | null = "Host"
) {
  cursor = 0;
  const props = {
    role: "host" as const,
    sessionId,
    userId: "host",
    setWarning: noop,
    streamingClient: client,
  };
  const audio = renderCapture(props);
  renderConnection({
    ...props,
    ...audio,
    allowNameCustomization,
    configuredName,
    clientDisplayName: "client",
    meetingDisplayTitle: "Planning",
    meetingStartedAtMs: 1,
    onMetricsSync: noop,
  });
  return audio;
}
try {
  if (scenario === "settings") {
    render("room", true, null);
    await idle();
    assert.equal(connections, 0);
    render();
    await idle();
    render("room", false);
    await idle();
    render("room", true, "New name");
    await idle();
    assert.deepEqual(
      [connections, closed, devices.length, active],
      [1, 0, 1, true]
    );
  } else if (scenario === "cancel") {
    render();
    dispose();
    render();
    await idle();
    assert.deepEqual(
      [connections, closed, devices.length, active],
      [1, 0, 1, true]
    );
  } else if (scenario === "replace") {
    render();
    await idle();
    render("next");
    await idle();
    stop.resolve();
    await idle();
    assert.equal(overlap, false);
    assert.deepEqual(
      [connections, closed, devices.length, active],
      [2, 1, 2, true]
    );
  } else if (scenario === "devices") {
    const capture = render();
    await idle();
    await capture.stopCapture();
    await capture.changeSources({ ...capture.sources, mic: "new" });
    const updated = render();
    await idle();
    assert.deepEqual([connections, closed, active], [1, 0, true]);
    await Promise.all([updated.startCapture(), updated.startCapture()]);
    assert.deepEqual(devices, [null, "new"]);
  }
} finally {
  stop.resolve();
  dispose();
  await idle();
}
assert.equal(active, false);
assert.equal(closed, connections);
