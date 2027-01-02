import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { AudioDevice } from "../live/capture/use-audio-capture";

export async function listInputs(): Promise<AudioDevice[]> {
  if (isTauri()) {
    return invoke("audio_capture_list_devices");
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter(
      (d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default"
    )
    .map((d, i) => ({
      id: d.deviceId,
      name: d.label || `Microphone ${i + 1}`,
      is_default: false,
    }));
}

type Level = (rms: number) => void;

async function browserMeter(id: string, level: Level, signal: AbortSignal) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: id ? { deviceId: { exact: id } } : true,
  });
  const track = stream.getAudioTracks()[0];
  const release = () => {
    for (const t of stream.getTracks()) {
      t.stop();
    }
  };
  if (signal.aborted) {
    release();
    return;
  }
  signal.addEventListener("abort", release, { once: true });
  let audio: AudioContext | undefined;
  try {
    const context = new AudioContext();
    audio = context;
    signal.addEventListener(
      "abort",
      () => {
        context.close().catch(() => undefined);
      },
      { once: true }
    );
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    await context.resume();
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (const sample of data) {
          sum += sample * sample;
        }
        level(Math.sqrt(sum / data.length));
      }, 64);
      signal.addEventListener(
        "abort",
        () => {
          clearInterval(timer);
          resolve();
        },
        { once: true }
      );
      track?.addEventListener(
        "ended",
        () => {
          clearInterval(timer);
          reject(new Error("Input disconnected"));
        },
        { once: true }
      );
    });
  } finally {
    release();
    if (audio && audio.state !== "closed" && !signal.aborted) {
      await audio.close();
    }
  }
}

// Device changes and StrictMode remounts must finish releasing the previous owner first.
let pending = Promise.resolve();
async function nativeMeter(id: string, level: Level, signal: AbortSignal) {
  if (signal.aborted) {
    return;
  }
  const owner = crypto.randomUUID();
  const onAudio = new Channel<ArrayBuffer>();
  let last = performance.now();
  onAudio.onmessage = (bytes) => {
    if (signal.aborted || bytes.byteLength !== 4) {
      return;
    }
    last = performance.now();
    level(new DataView(bytes).getFloat32(0, true));
  };
  await invoke("audio_capture_start", {
    owner,
    role: "preview",
    micDeviceId: id || null,
    onAudio,
  });
  try {
    if (signal.aborted) {
      return;
    }
    last = performance.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setInterval(() => {
        if (performance.now() - last > 3500) {
          clearInterval(timer);
          reject(new Error("Input interrupted"));
        }
      }, 1000);
      signal.addEventListener(
        "abort",
        () => {
          clearInterval(timer);
          resolve();
        },
        { once: true }
      );
    });
  } finally {
    await invoke("audio_capture_stop", { owner });
  }
}

export function waitForNativeMicPreview() {
  return pending;
}

export function monitorInput(id: string, level: Level, signal: AbortSignal) {
  if (!isTauri()) {
    return Promise.resolve().then(() =>
      signal.aborted ? undefined : browserMeter(id, level, signal)
    );
  }
  const run = pending.then(() => nativeMeter(id, level, signal));
  pending = run.catch(() => undefined);
  return run;
}
