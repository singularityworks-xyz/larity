import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Channel } from "@tauri-apps/api/core";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { monitorInput, waitForNativeMicPreview } from "./mic-preview";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalTauri = Object.getOwnPropertyDescriptor(globalThis, "isTauri");
beforeEach(() => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { crypto: globalThis.crypto },
  });
  Object.defineProperty(globalThis, "isTauri", {
    configurable: true,
    value: true,
  });
});
afterEach(() => {
  clearMocks();
  for (const [key, desc] of [
    ["window", originalWindow],
    ["isTauri", originalTauri],
  ] as const) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("changing microphones during startup waits for release and ignores late levels", async () => {
  const events: string[] = [];
  const levels: number[] = [];
  const a = new AbortController();
  const b = new AbortController();
  const owners: string[] = [];
  const released: string[] = [];
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  mockIPC(async (cmd, args) => {
    const input = args as {
      owner: string;
      micDeviceId: string;
      role: string;
      onAudio: Channel<ArrayBuffer>;
    };
    if (cmd === "audio_capture_start") {
      events.push(input.micDeviceId);
      owners.push(input.owner);
      expect(input.role).toBe("preview");
      if (input.micDeviceId === "usb") {
        started.resolve();
        await release.promise;
      }
      input.onAudio.onmessage(new Float32Array([0.25]).buffer);
    } else if (cmd === "audio_capture_stop") {
      released.push(input.owner);
      events.push("released");
    }
  });
  const first = monitorInput("usb", (n) => levels.push(n), a.signal);
  await started.promise;
  a.abort();
  const second = monitorInput(
    "headset",
    (n) => {
      levels.push(n);
      b.abort();
    },
    b.signal
  );
  release.resolve();
  await Promise.all([first, second]);
  expect(levels).toEqual([0.25]);
  expect(events).toEqual(["usb", "released", "headset", "released"]);
  expect(released).toEqual(owners);
  expect(new Set(owners).size).toBe(2);
});
test("a rejected preview never stops another capture", async () => {
  const commands: string[] = [];
  mockIPC((cmd) => {
    commands.push(cmd);
    throw new Error("busy");
  });
  await expect(
    monitorInput("", () => undefined, new AbortController().signal)
  ).rejects.toThrow("busy");
  expect(commands).toEqual(["audio_capture_start"]);
});

test("joining waits until native preview has released the device", async () => {
  const abort = new AbortController();
  const stopping = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  mockIPC(async (command, args) => {
    if (command === "audio_capture_start") {
      const { onAudio } = args as { onAudio: Channel<ArrayBuffer> };
      onAudio.onmessage(new Float32Array([0.25]).buffer);
    }
    if (command === "audio_capture_stop") {
      stopping.resolve();
      await stopped.promise;
    }
  });
  const preview = monitorInput("", () => abort.abort(), abort.signal);
  await stopping.promise;
  let canJoin = false;
  const handoff = waitForNativeMicPreview().then(() => {
    canJoin = true;
  });
  await Promise.resolve();
  expect(canJoin).toBe(false);
  stopped.resolve();
  await Promise.all([preview, handoff]);
  expect(canJoin).toBe(true);
});
