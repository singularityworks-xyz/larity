import {
  type Channel,
  frameBytes,
  frameSamples,
} from "@larity/contracts/audio";
import {
  type Lease,
  recordingCheckpoint,
  recordSegment,
} from "@larity/db/meeting-runtime";
import { PutObjectCommand, type S3Client } from "@larity/infra/s3";

import { RecordingWrites } from "./recording-writes";

// Uploads can wait on the network without tying up database capacity.
const uploads = new RecordingWrites(24, "realtime.recording_upload_wait_ms", {
  count: 4,
  intervalMs: 12,
});
const commits = new RecordingWrites(8);
const batchFrames = 128;
const maxPendingBatches = 8;

// Spread synchronized microphones across the latter half of the first
// segment. Subsequent writes stay 128 frames apart, preserving the phase
// without timers, smaller steady-state objects or an extra copy of PCM.
function initialBatchFrames(id: string) {
  const half = batchFrames / 2;
  let slot = 0;
  for (let i = 0; i < id.length; i++) {
    slot = (slot * 31 + id.charCodeAt(i)) % half;
  }
  return half + slot;
}

export async function openRecording(
  lease: Lease,
  client: S3Client,
  bucket: string,
  onRecorded: (channel: Channel, nextSequence: number) => void,
  onFailure?: (error: Error) => void
) {
  const checkpoint = await recordingCheckpoint(lease);
  if (!checkpoint) {
    throw new Error("No active recording lease");
  }
  const owner = new AbortController();
  const channel = (id: Channel, offset: bigint) =>
    new ChannelWriter(
      {
        id,
        lease,
        client,
        bucket,
        onRecorded,
        onFailure,
        signal: owner.signal,
      },
      Number(offset)
    );
  const channels = [
    channel(0, checkpoint.mic),
    channel(1, checkpoint.system),
  ] as const;
  return {
    abort: () => owner.abort(),
    state: checkpoint.state,
    cursors: [
      Number(checkpoint.mic) / frameSamples,
      Number(checkpoint.system) / frameSamples,
    ] as const,
    finish(next: readonly [number, number]) {
      channels[0].finish(next[0]);
      channels[1].finish(next[1]);
    },
    append(id: Channel, sequence: number, pcm: Uint8Array) {
      return channels[id].append(sequence, pcm);
    },
    async flush(): Promise<[number, number]> {
      const [mic, system] = await Promise.allSettled([
        channels[0].flush(),
        channels[1].flush(),
      ]);
      if (mic.status === "rejected") {
        throw mic.reason;
      }
      if (system.status === "rejected") {
        throw system.reason;
      }
      return [mic.value, system.value];
    },
  };
}

interface Destination {
  bucket: string;
  client: S3Client;
  id: Channel;
  lease: Lease;
  onFailure?: (error: Error) => void;
  onRecorded: (channel: Channel, nextSequence: number) => void;
  signal: AbortSignal;
}

class ChannelWriter {
  private readonly destination: Destination;
  private next: number;
  private frames: Buffer[] = [];
  private queue = Promise.resolve();
  private pending = 0;
  private target: number;
  private failure: Error | null = null;

  constructor(destination: Destination, offset: number) {
    if (!Number.isSafeInteger(offset) || offset % frameSamples !== 0) {
      throw new Error("Invalid recording cursor");
    }
    this.destination = destination;
    this.next = offset / frameSamples;
    this.target = offset
      ? batchFrames
      : initialBatchFrames(destination.lease.meetingId);
  }
  append(sequence: number, pcm: Uint8Array) {
    if (this.failure) {
      throw this.failure;
    }
    if (
      !Number.isSafeInteger(sequence) ||
      sequence < 0 ||
      sequence > 0xff_ff_ff_ff ||
      pcm.length !== frameBytes
    ) {
      throw new Error("Invalid recording frame");
    }
    if (sequence < this.next) {
      return false;
    }
    if (sequence > this.next) {
      this.enqueue(sequence - this.next);
      this.next = sequence;
    }
    this.frames.push(Buffer.from(pcm));
    this.next++;
    if (this.frames.length === this.target) {
      this.enqueue(0);
    }
    return true;
  }
  finish(end: number) {
    if (end < this.next || !Number.isSafeInteger(end)) {
      throw new Error("Invalid final cursor");
    }
    this.enqueue(end - this.next);
    this.next = end;
  }
  async flush() {
    const end = this.next * frameSamples;
    try {
      this.enqueue(0);
    } finally {
      // A full backlog can reject the last batch while a prior write is active.
      await this.queue;
    }
    if (this.failure) {
      throw this.failure;
    }
    return end;
  }
  private enqueue(missing: number) {
    if (!(this.frames.length || missing)) {
      return;
    }
    if (this.pending >= maxPendingBatches) {
      this.failure = new Error(
        "Recording storage stalled. Resume from durable cursor."
      );
      throw this.failure;
    }
    const start = this.next - this.frames.length;
    const batch = this.frames;
    this.frames = [];
    this.target = batchFrames;
    this.pending++;
    this.queue = this.queue
      .then(async () => {
        if (this.failure) {
          return;
        }
        const next = await this.write(start, batch, missing);
        this.destination.onRecorded(this.destination.id, next);
      })
      .catch((error: unknown) => {
        this.failure =
          error instanceof Error ? error : new Error("Recording commit failed");
        this.destination.onFailure?.(this.failure);
      })
      .finally(() => {
        this.pending--;
      });
  }

  private async write(start: number, batch: Buffer[], missing: number) {
    const { lease, id: channel, bucket, client, signal } = this.destination;
    const end = start + batch.length;
    if (batch.length) {
      const objectKey = `${lease.orgId}/${lease.meetingId}/${lease.generation}/${channel}/${start}-${crypto.randomUUID()}.pcm16`;
      await uploads.run(() => {
        signal.throwIfAborted();
        // Copy only once admitted, then release the individual frame buffers.
        const body = Buffer.concat(batch);
        batch.length = 0;
        return client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: objectKey,
            Body: body,
            IfNoneMatch: "*",
            ContentType: "application/octet-stream",
          }),
          {
            abortSignal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          }
        );
      });
      const recorded = await commits.run(() => {
        signal.throwIfAborted();
        return recordSegment(lease, {
          kind: "audio",
          objectKey,
          channel,
          offsetSamples: BigInt(start * frameSamples),
          lengthSamples: (end - start) * frameSamples,
        });
      });
      if (!recorded) {
        throw new Error("Recording ownership changed");
      }
    }
    if (missing) {
      const recorded = await commits.run(() => {
        signal.throwIfAborted();
        return recordSegment(lease, {
          kind: "gap",
          reason: "missing capture frames",
          channel,
          offsetSamples: BigInt(end * frameSamples),
          lengthSamples: missing * frameSamples,
        });
      });
      if (!recorded) {
        throw new Error("Gap ownership changed");
      }
    }
    return end + missing;
  }
}
