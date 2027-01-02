import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface VadCallbacks {
  onAmplitude?: (rms: number) => void;
  onSpeechEnd: () => void;
  onSpeechStart: () => void;
}

export class VadManager {
  private release?: () => void;
  async start(callbacks: VadCallbacks) {
    this.destroy();
    const owner = crypto.randomUUID();
    let cancelled = false;
    const cleanups: Array<() => void> = [];
    const track = (cleanup: () => void) => {
      if (cancelled) {
        cleanup();
      } else {
        cleanups.push(cleanup);
      }
    };
    function release() {
      cancelled = true;
      for (const cleanup of cleanups.splice(0)) {
        cleanup();
      }
    }
    this.release = release;
    try {
      track(await listen("vad-speech-start", callbacks.onSpeechStart));
      track(await listen("vad-speech-end", callbacks.onSpeechEnd));
      if (callbacks.onAmplitude && !cancelled) {
        const amplitude = callbacks.onAmplitude;
        track(
          await listen<number>("vad-amplitude", (e) => amplitude(e.payload))
        );
        await invoke("vad_set_amplitude_listener", { enabled: true });
        track(() =>
          invoke("vad_set_amplitude_listener", { enabled: false }).catch(
            () => undefined
          )
        );
      }
      if (cancelled) {
        return;
      }
      await invoke("vad_start", { owner });
      track(() => invoke("vad_stop", { owner }).catch(() => undefined));
    } catch (error) {
      release();
      throw error;
    }
  }
  destroy() {
    this.release?.();
    this.release = undefined;
  }
}
