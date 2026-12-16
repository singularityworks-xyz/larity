import type { validateRecording } from "@larity/infra/recording";
import { GetObjectCommand, type S3Client } from "@larity/infra/s3";

const BLOCK_SAMPLES = 8192;
async function getRange(
  client: S3Client,
  bucket: string,
  key: string,
  offset: number,
  length: number,
  signal: AbortSignal
): Promise<Buffer> {
  const response = await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      Range: `bytes=${offset}-${offset + length - 1}`,
    }),
    { abortSignal: signal }
  );
  if (!response.Body) {
    throw new Error("Recording segment has no body");
  }
  const result = Buffer.alloc(length);
  let pos = 0;
  for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
    if (pos + chunk.byteLength > length) {
      throw new Error("Recording segment range is too large");
    }
    result.set(chunk, pos);
    pos += chunk.byteLength;
  }
  if (pos !== length) {
    throw new Error("Recording segment range is truncated");
  }
  return result;
}

export async function* streamRecording(
  client: S3Client,
  bucket: string,
  recording: ReturnType<typeof validateRecording>,
  channel: "0" | "1" | "stereo",
  signal: AbortSignal
): AsyncGenerator<Buffer> {
  const cursors: [number, number] = [0, 0];
  for (let offset = 0; offset < recording.samples; offset += BLOCK_SAMPLES) {
    const size = Math.min(BLOCK_SAMPLES, recording.samples - offset);
    const readChannel = async (id: 0 | 1) => {
      const data = Buffer.alloc(size * 2);
      let sample = offset;
      const until = Math.min(offset + size, recording.lengths[id]);
      const rows = recording.channels[id];
      while (sample < until) {
        let segment = rows[cursors[id]];
        while (
          segment &&
          Number(segment.offsetSamples) + segment.lengthSamples <= sample
        ) {
          cursors[id]++;
          segment = rows[cursors[id]];
        }
        if (!segment) {
          throw new Error("Recording segment missing");
        }
        const segmentStart = Number(segment.offsetSamples);
        const count = Math.min(
          until - sample,
          segmentStart + segment.lengthSamples - sample
        );
        if (segment.objectKey) {
          const part = await getRange(
            client,
            bucket,
            segment.objectKey,
            (sample - segmentStart) * 2,
            count * 2,
            signal
          );
          part.copy(data, (sample - offset) * 2);
        }
        sample += count;
      }
      return data;
    };
    if (channel === "stereo") {
      const [left, right] = await Promise.all([readChannel(0), readChannel(1)]);
      const interleaved = Buffer.alloc(size * 4);
      for (let i = 0; i < size; i++) {
        left.copy(interleaved, i * 4, i * 2, i * 2 + 2);
        right.copy(interleaved, i * 4 + 2, i * 2, i * 2 + 2);
      }
      yield interleaved;
    } else {
      yield await readChannel(channel === "0" ? 0 : 1);
    }
  }
}
