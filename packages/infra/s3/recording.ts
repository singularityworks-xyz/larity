export interface Segment {
  channel: number;
  lengthSamples: number;
  objectKey: string | null;
  offsetSamples: bigint;
}

const MAX_WAV_DATA = 0xff_ff_ff_ff - 36;

export function validateRecording(
  manifest: unknown,
  segments: Segment[],
  channel: "0" | "1" | "stereo"
) {
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !("version" in manifest) ||
    manifest.version !== 1 ||
    !("finalSamples" in manifest) ||
    !Array.isArray(manifest.finalSamples) ||
    manifest.finalSamples.length !== 2 ||
    !manifest.finalSamples.every(
      (n: unknown) => Number.isSafeInteger(n) && typeof n === "number" && n >= 0
    )
  ) {
    throw new Error("Invalid sealed recording manifest");
  }
  const lengths: [number, number] = [
    manifest.finalSamples[0],
    manifest.finalSamples[1],
  ];
  const selectChannel = (id: 0 | 1) => {
    let end = 0;
    const rows = segments
      .filter((s) => s.channel === id)
      .sort((a, b) => {
        if (a.offsetSamples < b.offsetSamples) {
          return -1;
        }
        if (a.offsetSamples > b.offsetSamples) {
          return 1;
        }
        return 0;
      });
    for (const segment of rows) {
      const start = Number(segment.offsetSamples);
      if (
        !Number.isSafeInteger(start) ||
        start !== end ||
        !Number.isSafeInteger(segment.lengthSamples) ||
        segment.lengthSamples <= 0 ||
        start + segment.lengthSamples > lengths[id]
      ) {
        throw new Error("Invalid sealed recording segments");
      }
      end = start + segment.lengthSamples;
    }
    if (end !== lengths[id]) {
      throw new Error("Incomplete sealed recording segments");
    }
    return rows;
  };
  const channels = [selectChannel(0), selectChannel(1)] as const;
  const samples =
    channel === "stereo"
      ? Math.max(...lengths)
      : lengths[channel === "0" ? 0 : 1];
  const channelsCount = channel === "stereo" ? 2 : 1;
  const dataLength = samples * channelsCount * 2;
  if (dataLength > MAX_WAV_DATA) {
    throw new Error("Recording exceeds WAV format size");
  }
  return { lengths, channels, samples, channelsCount, dataLength };
}
