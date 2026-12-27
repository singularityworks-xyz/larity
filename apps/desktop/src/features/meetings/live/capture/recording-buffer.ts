import {
  type Channel,
  decodeAudio,
  frameBytes,
  headerBytes,
} from "@larity/contracts/audio";

interface Frame {
  data: Uint8Array;
  ts: number;
}

// Sent audio remains replayable until its channel's durable cursor passes it.
// The two queues are bounded even if a socket never acknowledges anything.
export class RecordingBuffer {
  private readonly pending: Frame[] = [];
  private readonly sent: Frame[] = [];
  private readonly evicted: [number, number] = [0, 0];
  private readonly limit: number;
  missing = false;

  constructor(limit: number) {
    this.limit = limit;
  }

  get queued() {
    return this.pending.length;
  }
  get unconfirmed() {
    return this.sent.length > 0 || this.evicted[0] > 0 || this.evicted[1] > 0;
  }
  get warning() {
    if (this.missing) {
      return "Some audio could not be recovered. Recording may contain gaps.";
    }
    if (this.evicted[0] || this.evicted[1]) {
      return "Recording confirmation is delayed. Some audio may be missing.";
    }
    return "";
  }
  private trim() {
    const excess = this.pending.length - this.limit;
    if (excess <= 0) {
      return 0;
    }
    this.pending.splice(0, excess);
    this.missing = true;
    return excess;
  }
  enqueue(frame: Frame) {
    this.pending.push(frame);
    return this.trim();
  }
  rewind() {
    // A later socket's ACK may cover a gap record. It cannot establish
    // whether previously evicted samples made it to the server.
    if (this.evicted.some(Boolean)) {
      this.missing = true;
    }
    this.evicted.fill(0);
    this.pending.unshift(...this.sent);
    this.sent.length = 0;
    return this.trim();
  }
  take() {
    return this.pending.shift();
  }
  retain(frame: Frame) {
    if (frame.data.byteLength !== frameBytes + headerBytes) {
      return;
    }
    this.sent.push(frame);
    if (this.sent.length <= this.limit) {
      return;
    }
    const removed = this.sent.shift();
    const packet = removed && decodeAudio(removed.data);
    if (packet) {
      this.evicted[packet.channel] = Math.max(
        this.evicted[packet.channel],
        packet.sequence + 1
      );
    } else {
      this.missing = true;
    }
  }
  acknowledge(channel: Channel, next: number) {
    if (next >= this.evicted[channel]) {
      this.evicted[channel] = 0;
    }
    let kept = 0;
    for (const frame of this.sent) {
      const packet = decodeAudio(frame.data);
      if (packet?.channel === channel && packet.sequence < next) {
        continue;
      }
      this.sent[kept++] = frame;
    }
    this.sent.length = kept;
  }
}
