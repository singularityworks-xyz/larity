import { afterEach, describe, expect, test } from "bun:test";
import { AudioStreamingClient, parseRawAudioFrame } from "./audio-streaming";

type MessageListener = (event: { data: unknown }) => void;

class FakeSocket {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: MessageListener | null = null;
  onopen: (() => void) | null = null;
  readonly readyState = FakeSocket.OPEN;
  readonly sent: unknown[] = [];
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  close(): void {
    // noop — fake socket needs no teardown
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
}

const sockets: FakeSocket[] = [];
const RealWebSocket = globalThis.WebSocket;

function installFakeSocket(): void {
  sockets.length = 0;
  globalThis.WebSocket = class extends FakeSocket {
    constructor(url: string) {
      super(url);
      sockets.push(this);
      queueMicrotask(() => {
        this.onopen?.();
        this.onmessage?.({
          data: JSON.stringify({ type: "audio_ready", nextSequence: [0, 0] }),
        });
      });
    }
  } as unknown as typeof WebSocket;
}

afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
});

describe("AudioStreamingClient", () => {
  test("dispatches stt_partial and stamps ws receive time", async () => {
    installFakeSocket();
    const client = new AudioStreamingClient({
      role: "host",
      userId: "u1",
      wsBaseUrl: "ws://127.0.0.1:9001",
    });
    client.connect("test-session-1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(client.getLastWsRecvPerf()).toBe(0);

    const received: unknown[] = [];
    client.subscribe("stt_partial", (data) => {
      received.push(data);
    });

    sockets[0]?.onmessage?.({
      data: JSON.stringify({ transcript: "hello", type: "stt_partial" }),
    });

    expect(received.length).toBe(1);
    expect(client.getLastWsRecvPerf()).toBeGreaterThan(0);
    client.disconnect();
  });

  test("switching sessions closes the old socket and rejects stale frames", async () => {
    installFakeSocket();
    const client = new AudioStreamingClient({
      role: "host",
      userId: "u1",
      wsBaseUrl: "ws://127.0.0.1:9001",
    });
    client.connect("session-a");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sockets.length).toBe(1);

    const stale = client.handleRawAudioFrame(
      requireFrame(buildRawFrame(0, 1_000_000n, [1, 2, 3])),
      "session-b"
    );
    expect(stale).toEqual({ sent: false, dropped: false });

    client.connect("session-b");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sockets.length).toBe(2);
    client.disconnect();
  });
});

function requireFrame(buffer: ArrayBuffer) {
  const frame = parseRawAudioFrame(buffer);
  if (!frame) {
    throw new Error("test fixture produced an unparsable frame");
  }
  return frame;
}

function buildRawFrame(
  tag: number,
  ts: bigint,
  samples: number[]
): ArrayBuffer {
  const buffer = new ArrayBuffer(9 + samples.length * 2);
  const view = new DataView(buffer);
  view.setUint8(0, tag);
  view.setBigUint64(1, ts, true);
  samples.forEach((sample, i) => {
    view.setInt16(9 + i * 2, sample, true);
  });
  return buffer;
}

describe("parseRawAudioFrame", () => {
  test("parses tag, ts, and sample view", () => {
    const frame = parseRawAudioFrame(
      buildRawFrame(1, 123456789n, [0, 1000, -1000])
    );
    expect(frame?.tag).toBe(1);
    expect(frame?.ts).toBe(123_456_789);
    expect(frame?.samples.length).toBe(6);
    const view = new DataView(
      frame?.samples.buffer ?? new ArrayBuffer(0),
      frame?.samples.byteOffset ?? 0,
      6
    );
    expect(view.getInt16(0, true)).toBe(0);
    expect(view.getInt16(2, true)).toBe(1000);
    expect(view.getInt16(4, true)).toBe(-1000);
  });

  test("rejects truncated buffers and unknown tags", () => {
    expect(parseRawAudioFrame(new ArrayBuffer(8))).toBeNull();
    expect(parseRawAudioFrame(buildRawFrame(7, 1n, [0]))).toBeNull();
  });
});

describe("handleRawAudioFrame", () => {
  test("sends tagged bytes with no sessionId and no base64", async () => {
    installFakeSocket();
    const client = new AudioStreamingClient({
      role: "host",
      userId: "u1",
      wsBaseUrl: "ws://127.0.0.1:9001",
    });
    client.connect("test-session-1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const buffer = buildRawFrame(0, 42n, [16, -16]);
    const result = client.handleRawAudioFrame(
      requireFrame(buffer),
      "test-session-1"
    );

    expect(result).toEqual({ dropped: false, sent: true });
    const sent = sockets[0]?.sent;
    expect(sent?.length).toBe(2);
    const frameBytes = sent?.[1] as Uint8Array;
    expect(frameBytes[0]).toBe(0);
    expect(frameBytes.length).toBe(5);
    const metrics = client.getMetrics();
    expect(metrics.framesSent).toBe(1);
    expect(metrics.lastFrameTs).toBe(42);
    client.disconnect();
  });

  test("drops frames when the socket is unavailable", () => {
    const client = new AudioStreamingClient({
      role: "host",
      userId: "u1",
      wsBaseUrl: "ws://127.0.0.1:9001",
    });
    const result = client.handleRawAudioFrame(
      requireFrame(buildRawFrame(1, 7n, [1])),
      "s"
    );
    expect(result).toEqual({ dropped: true, sent: false });
    expect(client.getMetrics().framesDropped).toBe(1);
  });
});

class ManualSocket {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onopen: (() => void) | null = null;
  readyState = ManualSocket.CONNECTING;
  bufferedAmount = 0;
  readonly sent: unknown[] = [];
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    manualSockets.push(this);
  }

  close(): void {
    // noop
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  open(cursors: [number, number] = [0, 0]): void {
    this.readyState = ManualSocket.OPEN;
    this.onopen?.();
    this.audioReady(cursors);
  }

  audioReady(nextSequence: [number, number]): void {
    this.onmessage?.({
      data: JSON.stringify({ type: "audio_ready", nextSequence }),
    });
  }
}

const manualSockets: ManualSocket[] = [];

function installManualSocket(): void {
  manualSockets.length = 0;
  globalThis.WebSocket = ManualSocket as unknown as typeof WebSocket;
}

describe("flush on open and timer (P4.9)", () => {
  test("frames queued while connecting flush on open", () => {
    installManualSocket();
    const client = new AudioStreamingClient({
      role: "host",
      userId: "u1",
      wsBaseUrl: "ws://127.0.0.1:9001",
    });
    client.connect("s");
    const sock = manualSockets[0];
    expect(sock?.readyState).toBe(ManualSocket.CONNECTING);

    client.handleRawAudioFrame(requireFrame(buildRawFrame(0, 1n, [5])), "s");
    expect(sock?.sent.length).toBe(0);
    expect(client.getMetrics().framesSent).toBe(0);

    sock?.open();
    expect(sock?.sent.length).toBe(2);
    expect(client.getMetrics().framesSent).toBe(1);
    client.disconnect();
  });

  test("50ms pump drains the queue when the socket opens silently", async () => {
    installManualSocket();
    const client = new AudioStreamingClient({
      role: "host",
      userId: "u1",
      wsBaseUrl: "ws://127.0.0.1:9001",
    });
    client.connect("s");
    const sock = manualSockets[0];

    client.handleRawAudioFrame(requireFrame(buildRawFrame(1, 2n, [6])), "s");
    expect(sock?.sent.length).toBe(0);

    if (sock) {
      sock.readyState = ManualSocket.OPEN;
      sock.audioReady([0, 0]);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sock?.sent.length).toBe(2);
    expect(client.getMetrics().framesSent).toBe(1);
    client.disconnect();
  });
});

test("only committed audio is discarded on reconnect, and STT retains the original anchor", async () => {
  installManualSocket();
  const client = new AudioStreamingClient({ wsBaseUrl: "ws://localhost:9001" });
  client.connect("s");
  const first = manualSockets[0];
  first?.open();
  for (let i = 0; i < 3; i++) {
    client.handleRawAudioFrame(
      { tag: 0, ts: 1000 + 32 * i, sequence: i, samples: new Uint8Array(1024) },
      "s"
    );
  }
  first?.onmessage?.({
    data: JSON.stringify({
      type: "audio_recorded",
      channel: 0,
      nextSequence: 1,
    }),
  });
  first?.onmessage?.({
    data: JSON.stringify({
      type: "audio_received",
      channel: 0,
      nextSequence: 3,
    }),
  });
  first?.onclose?.({ code: 1006 });
  client.handleRawAudioFrame(
    { tag: 0, ts: 1096, sequence: 3, samples: new Uint8Array(1024) },
    "s"
  );
  client.connect("s");
  const second = manualSockets[1];
  second?.open([3, 0]);
  expect(
    second?.sent.map((d) =>
      d instanceof Uint8Array
        ? new DataView(d.buffer, d.byteOffset).getUint32(9, true)
        : "anchor"
    )
  ).toEqual([1, 2, 3]);
  const draining = client.drain();
  second?.onmessage?.({
    data: JSON.stringify({
      type: "audio_recorded",
      channel: 0,
      nextSequence: 4,
    }),
  });
  expect(await draining).toBe(true);
  expect(JSON.parse(String(second?.sent[3]))).toMatchObject({
    type: "audio_end",
    nextSequence: [4, 0],
  });
  client.disconnect();
});

test("a recreated host rebases buffered audio to each channel's server cursor", () => {
  installManualSocket();
  const client = new AudioStreamingClient({ wsBaseUrl: "ws://localhost:9001" });
  client.connect("s");
  const socket = manualSockets[0];
  if (!socket) {
    throw new Error("Expected a socket");
  }
  socket.readyState = ManualSocket.OPEN;
  socket.onopen?.();
  client.beginCapture();
  for (const tag of [0, 1]) {
    client.handleRawAudioFrame(
      { tag, ts: 1000, sequence: 0, samples: new Uint8Array(1024) },
      "s"
    );
  }
  expect(socket.sent).toHaveLength(0);
  socket.audioReady([1000, 700]);
  client.handleRawAudioFrame(
    { tag: 0, ts: 1032, sequence: 1, samples: new Uint8Array(1024) },
    "s"
  );
  expect(
    socket.sent.flatMap((d) =>
      d instanceof Uint8Array
        ? [new DataView(d.buffer, d.byteOffset).getUint32(9, true)]
        : []
    )
  ).toEqual([1000, 700, 1001]);
  expect(client.getMetrics().framesDropped).toBe(0);
  client.disconnect();
});

test("alert receipts follow handler acceptance and stay on the original socket", async () => {
  installFakeSocket();
  const client = new AudioStreamingClient({
    wsBaseUrl: "ws://127.0.0.1:9001",
    userId: "u1",
  });
  client.connect("room");
  await Promise.resolve();
  const id = "alert-1";
  const packet = { type: "alert", id, deliveryId: crypto.randomUUID() };
  const socket = sockets[0];
  const receive = (data: object) =>
    socket?.onmessage?.({ data: JSON.stringify(data) });
  receive(packet);
  expect(socket?.sent).toHaveLength(0);
  let accept: (() => void) | undefined;
  client.subscribe("alert", (_, confirm) => {
    accept = confirm;
  });
  receive(packet);
  expect(socket?.sent).toHaveLength(0);
  accept?.();
  accept?.();
  expect(socket?.sent).toHaveLength(1);
  expect(JSON.parse(String(socket?.sent[0]))).toEqual({
    type: "alert_ack",
    id,
    deliveryId: packet.deliveryId,
  });
  receive({ type: "alert_retracted", id, deliveryId: crypto.randomUUID() });
  accept?.();
  expect(socket?.sent).toHaveLength(2);
  receive({ type: "alert", id });
  expect(accept).toBeUndefined();
  receive(packet);
  client.connect("other-room");
  accept?.();
  expect(socket?.sent).toHaveLength(2);
  expect(sockets[1]?.sent).toHaveLength(0);
  client.disconnect();
});

function frameAt(sequence: number, tag = 0) {
  return {
    tag,
    sequence,
    ts: 1000 + sequence * 32,
    samples: new Uint8Array(1024),
  };
}
function confirm(
  socket: ManualSocket | undefined,
  nextSequence: number,
  channel = 0
) {
  socket?.onmessage?.({
    data: JSON.stringify({ type: "audio_recorded", channel, nextSequence }),
  });
}
function manualClient() {
  installManualSocket();
  const client = new AudioStreamingClient({
    wsBaseUrl: "ws://localhost:9001",
    maxPendingFrames: 2,
  });
  client.connect("one");
  return client;
}

test("a recovery-buffer drop survives a successful reconnect and cannot pass the final drain", async () => {
  const client = manualClient();
  try {
    const first = manualSockets[0];
    first?.open();
    client.handleRawAudioFrame(frameAt(0), "one");
    first?.onclose?.({ code: 1006 });
    client.handleRawAudioFrame(frameAt(1), "one");
    client.handleRawAudioFrame(frameAt(2), "one");
    client.connect("one");
    const second = manualSockets[1];
    second?.open();
    confirm(second, 3);
    expect(client.getMetrics().framesDropped).toBe(1);
    expect(client.getWarning()).toContain("gaps");
    expect(await client.drain()).toBe(false);
    // Keep the final sequence visible to the server so it can account for gaps.
    expect(
      JSON.parse(String(second?.sent[second.sent.length - 1]))
    ).toMatchObject({
      type: "audio_end",
      nextSequence: [3, 0],
    });
    client.connect("two");
    manualSockets[2]?.open();
    expect(client.getWarning()).toBe("");
    expect(await client.drain()).toBe(true);
  } finally {
    client.disconnect();
  }
});

test("a native sequence gap stays visible after later frames are acknowledged", async () => {
  const client = manualClient();
  try {
    const first = manualSockets[0];
    first?.open();
    client.handleRawAudioFrame(frameAt(2), "one");
    client.handleRawAudioFrame(frameAt(3), "one");
    confirm(first, 4);
    expect(client.getMetrics().framesDropped).toBe(2);
    expect(client.getWarning()).toContain("gaps");
    expect(await client.drain()).toBe(false);
  } finally {
    client.disconnect();
  }
});

test("a delayed recording receipt can still prove eviction on the original socket was harmless", async () => {
  const client = manualClient();
  try {
    const first = manualSockets[0];
    first?.open();
    for (const i of [0, 1, 2]) {
      client.handleRawAudioFrame(frameAt(i), "one");
    }
    expect(client.getWarning()).toContain("confirmation");
    confirm(first, 3, 1);
    expect(client.getWarning()).toContain("confirmation");
    confirm(first, 3);
    expect(client.getWarning()).toBe("");
    expect(await client.drain()).toBe(true);
  } finally {
    client.disconnect();
  }
});

test("an evicted frame without a receipt cannot be certified by a different connection", async () => {
  const client = manualClient();
  try {
    const first = manualSockets[0];
    first?.open();
    for (const i of [0, 1, 2]) {
      client.handleRawAudioFrame(frameAt(i), "one");
    }
    first?.onclose?.({ code: 1006 });
    client.connect("one");
    const second = manualSockets[1];
    second?.open();
    confirm(second, 3);
    expect(client.getWarning()).toContain("gaps");
    expect(await client.drain()).toBe(false);
  } finally {
    client.disconnect();
  }
});

test("an old meeting drain cannot end, approve or change the warning of a new socket", async () => {
  const client = manualClient();
  try {
    client.handleRawAudioFrame(frameAt(0), "one");
    const draining = client.drain(100);
    client.connect("two");
    const second = manualSockets[1];
    second?.open();
    expect(await draining).toBe(false);
    expect(second?.sent).toEqual([]);
    expect(client.getWarning()).toBe("");
  } finally {
    client.disconnect();
  }
});

function retrySchedule(role: "host" | "participant", established: boolean) {
  const realTimer = globalThis.setTimeout;
  let waitMs = 0;
  let next: (() => void) | undefined;
  installManualSocket();
  const client = new AudioStreamingClient({
    role,
    wsBaseUrl: "ws://localhost:9001",
  });
  try {
    // Execute only each socket's final scheduled callback. Closing the socket
    // cancels the handshake timer before scheduling its next attempt.
    globalThis.setTimeout = ((fn: () => void, ms: number) => {
      waitMs = ms;
      next = fn;
      return 0;
    }) as unknown as typeof setTimeout;
    client.connect("one");
    if (established) {
      manualSockets[0]?.open();
    }
    const backoff: number[] = [];
    for (let index = 0; index < 11; index++) {
      next = undefined;
      manualSockets[index]?.onclose?.({ code: 1006 });
      const retry = next as (() => void) | undefined;
      if (!retry) {
        break;
      }
      backoff.push(waitMs);
      retry();
    }
    return backoff;
  } finally {
    globalThis.setTimeout = realTimer;
    client.disconnect();
  }
}

test("an interrupted host gets eight quick retry opportunities while the server holds its place", () => {
  const waits = retrySchedule("host", true);
  expect(waits).toHaveLength(10);
  expect(waits.slice(0, 8).reduce((a, b) => a + b, 0)).toBeLessThan(30_000);
  expect(waits.every((d) => d >= 1000)).toBe(true);
  expect(retrySchedule("participant", true)[4]).toBeGreaterThanOrEqual(16_000);
  expect(retrySchedule("host", false)[4]).toBeGreaterThanOrEqual(16_000);
});

test("a reconnect receipt prunes already stored replay while a congested socket cannot send", async () => {
  installManualSocket();
  const client = new AudioStreamingClient({ wsBaseUrl: "ws://localhost:9001" });
  client.connect("one");
  try {
    const first = manualSockets[0];
    first?.open();
    for (const tag of [0, 1]) {
      for (let i = 0; i < 128; i++) {
        client.handleRawAudioFrame(frameAt(i, tag), "one");
      }
    }
    first?.onclose?.({ code: 1006 });
    client.handleRawAudioFrame(frameAt(128, 0), "one");
    client.connect("one");
    const second = manualSockets[1];
    if (!second) {
      throw new Error("Missing reconnected socket");
    }
    second.bufferedAmount = 100_000;
    second.open();
    expect(second.sent).toHaveLength(0);
    confirm(second, 128, 0);
    confirm(second, 128, 1);
    // An out-of-bounds cursor cannot drop newly captured, unsent audio.
    confirm(second, 129, 0);
    second.bufferedAmount = 0;
    const drain = client.drain(100);
    const replay = second.sent.filter(
      (f): f is Uint8Array => f instanceof Uint8Array
    );
    confirm(second, 129, 0);
    expect(await drain).toBe(true);
    expect(replay).toHaveLength(1);
    const saved = replay[0];
    if (!saved) {
      throw new Error("Expected one new audio packet");
    }
    expect(
      new DataView(saved.buffer, saved.byteOffset).getUint32(9, true)
    ).toBe(128);
  } finally {
    client.disconnect();
  }
});
