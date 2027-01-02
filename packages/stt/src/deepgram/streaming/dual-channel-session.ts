import { DeepgramConnection } from "./connection";

export const WS_AUDIO_TAG_MIC = 0;
export const WS_AUDIO_TAG_SYS = 1;

export interface DualChannelSession {
  close: () => Promise<void>;
  preconnect: () => void;
  reserveRemoteSpeakers: (count: number) => void;
  sendAudio: (
    audioBuffer: Buffer,
    sequence?: number,
    capturedAtMs?: number
  ) => void;
  setAudioStreamStart: (serverAudioStartTs: number) => void;
}

export function createDualChannelSession(
  sessionId: string
): DualChannelSession {
  const mic = new DeepgramConnection(sessionId, WS_AUDIO_TAG_MIC);
  const sys = new DeepgramConnection(sessionId, WS_AUDIO_TAG_SYS);

  return {
    reserveRemoteSpeakers: (count: number) => sys.reserveSpeakers(count),
    preconnect(): void {
      mic.preconnect();
      sys.preconnect();
    },

    sendAudio(
      audioBuffer: Buffer,
      sequence?: number,
      capturedAtMs?: number
    ): void {
      if (audioBuffer.length < 2) {
        return;
      }
      const tag = audioBuffer[0];
      const pcm = audioBuffer.subarray(1);

      if (tag === WS_AUDIO_TAG_MIC) {
        mic.sendAudio(pcm, sequence, capturedAtMs);
      } else if (tag === WS_AUDIO_TAG_SYS) {
        sys.sendAudio(pcm, sequence, capturedAtMs);
      }
    },

    setAudioStreamStart(serverAudioStartTs: number): void {
      mic.setAudioStreamStart(serverAudioStartTs);
      sys.setAudioStreamStart(serverAudioStartTs);
    },

    async close() {
      await Promise.all([mic.close(), sys.close()]);
    },
  };
}
