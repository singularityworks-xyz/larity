// A packet belongs to the authenticated socket's meeting and lease.
// High bit marks sequenced PCM16. All integer fields are little endian.
// Wait for the host before sealing an unexpectedly disconnected meeting.
export const hostReconnectWindowMs = 30_000;
export const frameSamples = 512;
export const frameBytes = frameSamples * 2;
export const headerBytes = 13;
export type Channel = 0 | 1;

export function encodeAudio(
  channel: Channel,
  sequence: number,
  capturedAtMs: number,
  pcm: Uint8Array
) {
  if (
    !Number.isSafeInteger(capturedAtMs) ||
    capturedAtMs < 0 ||
    !Number.isInteger(sequence) ||
    sequence < 0 ||
    sequence > 0xff_ff_ff_ff ||
    pcm.length !== frameBytes
  ) {
    throw new RangeError("Invalid audio packet");
  }
  const bytes = new Uint8Array(headerBytes + frameBytes);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 128 + channel);
  view.setBigUint64(1, BigInt(capturedAtMs), true);
  view.setUint32(9, sequence, true);
  bytes.set(pcm, headerBytes);
  return bytes;
}

export function decodeAudio(bytes: Uint8Array) {
  const tag = bytes[0];
  if (
    (tag !== 128 && tag !== 129) ||
    bytes.byteLength !== headerBytes + frameBytes
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const capturedAtMs = Number(view.getBigUint64(1, true));
  if (!Number.isSafeInteger(capturedAtMs)) {
    return null;
  }
  const sequence = view.getUint32(9, true);
  return {
    channel: tag === 128 ? 0 : 1,
    sequence,
    offsetSamples: sequence * frameSamples,
    capturedAtMs,
    pcm: bytes.subarray(headerBytes),
  } as const;
}
