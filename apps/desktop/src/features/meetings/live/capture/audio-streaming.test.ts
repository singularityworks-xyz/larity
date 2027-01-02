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
  test("only a connected host can send a participant role change", async () => {
    installFakeSocket();
    for (const role of ["host", "participant"] as const) {
      const client = new AudioStreamingClient({
        role,
        userId: "u1",
        wsBaseUrl: "ws://127.0.0.1:9001",
      });
      const change = () =>
        client.changeParticipantRole("meeting", "speaker-2", "EXTERNAL");
      expect(change()).toEqual(false);
      client.connect("meeting");
      await new Promise((resolve) => setTimeout(resolve, 0));
      const socket = sockets.pop();
      if (!socket) {
        throw new Error("Missing meeting socket");
      }
      const count = socket.sent.length;
      expect(change()).toEqual(role === "host");
      if (role === "host") {
        expect(JSON.parse(String(socket.sent[count]))).toMatchObject({
          type: "participant_role_change",
          sessionId: "meeting",
          speakerId: "speaker-2",
          role: "EXTERNAL",
        });
      } else {
        expect(socket.sent.length).toBe(count);
      }
      client.disconnect();
    }
  });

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

  open(): void {
    this.readyState = ManualSocket.OPEN;
    this.onopen?.();
    this.onmessage?.({
      data: JSON.stringify({ type: "audio_ready", nextSequence: [0, 0] }),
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

  test("50ms pump drains queued audio when backpressure clears", async () => {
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
      sock.bufferedAmount = 100_000;
      sock.open();
      expect(sock.sent.length).toBe(0);
      sock.bufferedAmount = 0;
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
  second?.open();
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

test("a recording gap remains visible after later audio is acknowledged", async () => {
  installManualSocket();
  const client = new AudioStreamingClient({
    role: "host",
    userId: "u1",
    wsBaseUrl: "ws://localhost",
  });
  client.connect("gap");
  const socket = manualSockets[0];
  socket?.open();
  client.handleRawAudioFrame(
    { tag: 0, ts: 1000, sequence: 1, samples: new Uint8Array(1024) },
    "gap"
  );
  socket?.onmessage?.({
    data: JSON.stringify({
      type: "audio_recorded",
      channel: 0,
      nextSequence: 2,
    }),
  });
  expect(await client.drain(100)).toBe(false);
  expect(client.getWarning()).toContain("gaps");
  client.disconnect();
});

test("dual-channel restart matches the Rust loopback replay trace", async () => {
  installManualSocket();
  const client = new AudioStreamingClient({
    wsBaseUrl: "ws://localhost",
    role: "host",
    userId: "u",
  });
  client.connect("s");
  const first = manualSockets[0];
  first?.open();
  const samples = new Uint8Array(1024);
  samples.set([0x34, 0x12]);
  for (const tag of [0, 1] as const) {
    client.handleRawAudioFrame({ tag, sequence: 0, ts: 1000, samples }, "s");
  }
  first?.onmessage?.({
    data: JSON.stringify({
      type: "audio_recorded",
      channel: 0,
      nextSequence: 1,
    }),
  });
  first?.onclose?.({ code: 1006 });
  client.beginCapture();
  client.handleRawAudioFrame({ tag: 0, sequence: 0, ts: 1032, samples }, "s");
  client.connect("s");
  const second = manualSockets[1];
  second?.open();
  expect(
    second?.sent.map((msg) => {
      const bytes = msg as Uint8Array;
      return [
        bytes[0],
        new DataView(bytes.buffer, bytes.byteOffset).getUint32(9, true),
        bytes[13],
        bytes[14],
      ];
    })
  ).toEqual([
    [129, 0, 52, 18],
    [128, 1, 52, 18],
  ]);
  const done = client.drain();
  for (const channel of [0, 1]) {
    second?.onmessage?.({
      data: JSON.stringify({
        type: "audio_recorded",
        channel,
        nextSequence: channel === 0 ? 2 : 1,
      }),
    });
  }
  expect(await done).toBe(true);
  expect(JSON.parse(String(second?.sent[2]))).toEqual({
    type: "audio_end",
    complete: true,
    nextSequence: [2, 1],
  });
  client.disconnect();
});

for (const seconds of [10, 45]) {
  test(`bounded recovery reports a ${seconds}s dual-source outage accurately`, async () => {
    installManualSocket();
    const client = new AudioStreamingClient({
      wsBaseUrl: "ws://localhost",
      role: "host",
      userId: "u",
    });
    client.connect("s");
    const socket = manualSockets[0];
    const samples = new Uint8Array(1024);
    const count = Math.ceil((seconds * 1000) / 32);
    for (let sequence = 0; sequence < count; sequence++) {
      for (const tag of [0, 1]) {
        client.handleRawAudioFrame(
          { tag, sequence, ts: 1000 + 32 * sequence, samples },
          "s"
        );
      }
    }
    socket?.open();
    const done = client.drain();
    for (const channel of [0, 1]) {
      socket?.onmessage?.({
        data: JSON.stringify({
          type: "audio_recorded",
          channel,
          nextSequence: count,
        }),
      });
    }
    expect(await done).toBe(seconds === 10);
    expect(client.getMetrics().framesDropped).toBe(
      Math.max(0, count * 2 - 1876)
    );
    client.disconnect();
  });
}

test("four hours of synthetic dual-source frames with batched ACKs", async () => {
  installManualSocket();
  const client = new AudioStreamingClient({
    wsBaseUrl: "ws://localhost",
    role: "host",
    userId: "u",
  });
  client.connect("s");
  const socket = manualSockets[0];
  if (!socket) {
    throw new Error("Missing socket");
  }
  socket.open();
  const samples = new Uint8Array(1024);
  for (let sequence = 0; sequence < 450_000; sequence++) {
    for (const tag of [0, 1]) {
      client.handleRawAudioFrame(
        { tag, sequence, ts: 1000 + 32 * sequence, samples },
        "s"
      );
    }
    if (sequence % 100 === 99) {
      for (const channel of [0, 1]) {
        socket.onmessage?.({
          data: JSON.stringify({
            type: "audio_recorded",
            channel,
            nextSequence: sequence + 1,
          }),
        });
      }
      socket.sent.length = 0;
    }
  }
  expect(await client.drain()).toBe(true);
  expect(client.getMetrics()).toMatchObject({
    framesSent: 900_000,
    framesDropped: 0,
  });
  client.disconnect();
}, 60_000);

test("only advances confirmations through sent frames and resets on session switch", () => {
  installManualSocket();
  const client = new AudioStreamingClient({ wsBaseUrl: "ws://localhost" });
  client.connect("a");
  const socket = manualSockets[0];
  if (!socket) {
    throw new Error("Missing socket");
  }
  socket.open();
  const ack = (nextSequence: number) =>
    socket.onmessage?.({
      data: JSON.stringify({
        type: "audio_recorded",
        channel: 0,
        nextSequence,
      }),
    });
  const frame = { tag: 0, ts: 1000, samples: new Uint8Array(1024) };
  client.handleRawAudioFrame(frame, "a");
  socket.bufferedAmount = 100_000;
  client.handleRawAudioFrame(frame, "a");
  ack(2);
  expect(client.getMetrics()).toMatchObject({
    confirmed: [0, 0],
    pending: 1,
    unconfirmed: 1,
  });
  ack(1);
  ack(0);
  expect(client.getMetrics()).toMatchObject({
    confirmed: [1, 0],
    pending: 1,
    unconfirmed: 0,
  });
  client.connect("b");
  ack(2);
  expect(client.getMetrics()).toMatchObject({
    confirmed: [0, 0],
    pending: 0,
    unconfirmed: 0,
    framesSent: 0,
    lastFrameTs: 0,
  });
  client.disconnect();
});
