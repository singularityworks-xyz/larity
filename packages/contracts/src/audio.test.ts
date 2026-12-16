import { expect, test } from "bun:test";
import { decodeAudio, encodeAudio, frameBytes } from "./audio";

test("capture offsets survive slicing, timestamps and both channels", () => {
  const pcm = new Uint8Array(frameBytes);
  pcm[12] = 123;
  for (const channel of [0, 1] as const) {
    const packet = encodeAudio(channel, 450_000, 1_800_000_000_000, pcm);
    const pooled = Buffer.concat([Buffer.alloc(27), packet]);
    expect(decodeAudio(pooled.subarray(27))).toEqual({
      channel,
      sequence: 450_000,
      offsetSamples: 230_400_000,
      capturedAtMs: 1_800_000_000_000,
      pcm,
    });
    expect(decodeAudio(packet.subarray(1))).toBeNull();
    packet[0] = 130;
    expect(decodeAudio(packet)).toBeNull();
  }
});
