import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  mock,
  test,
} from "bun:test";
import { subscribeLocalEvents } from "../../local-events";
import { resetMetrics } from "../../metrics";
import type { SttResult } from "../../types";

type Handler = (...args: unknown[]) => void;

class ManualLiveSocket {
  sent = 0;
  finalized = 0;
  sendFinalize() {
    this.finalized++;
    throw new Error("Unavailable");
  }
  readonly handlers = new Map<string, Handler[]>();
  closed = false;

  on(event: string, callback: Handler): void {
    const list = this.handlers.get(event) ?? [];
    list.push(callback);
    this.handlers.set(event, list);
  }

  connect(): void {
    // noop — tests emit open manually
  }

  waitForOpen(): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.on("open", () => resolve(undefined));
      this.on("error", (error) => reject(error));
    });
  }

  sendMedia(): void {
    this.sent++;
  }

  close(): void {
    this.closed = true;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const handler of this.handlers.get(event) ?? []) {
      handler(...args);
    }
  }
}

const createdSockets: ManualLiveSocket[] = [];
const published: Array<{ channel: string; result: SttResult }> = [];

mock.module("../client", () => ({
  getDeepgramClient: () => ({
    listen: {
      v1: {
        connect: () => {
          const socket = new ManualLiveSocket();
          createdSockets.push(socket);
          return Promise.resolve(socket);
        },
      },
    },
  }),
}));

mock.module("@larity/db/redis", () => ({
  publishSystemEvent: () => Promise.resolve(),
}));

afterAll(() => mock.restore());

import { DeepgramConnection } from "./connection";
import { CueEndpoint } from "./cue-endpoint";

function tick(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function finalResult(start: number, duration = 2): Record<string, unknown> {
  return {
    channel: {
      alternatives: [{ confidence: 0.9, transcript: "hello world today" }],
    },
    duration,
    is_final: true,
    speech_final: true,
    start,
    type: "Results",
  };
}

describe("DeepgramConnection speech-timestamp anchor", () => {
  let unsubscribe: () => void;
  beforeEach(() => {
    unsubscribe = subscribeLocalEvents((channel, message) => {
      published.push({ channel, result: JSON.parse(message) as SttResult });
    });
    createdSockets.length = 0;
    published.length = 0;
    resetMetrics();
  });

  afterEach(() => unsubscribe());

  test.each([
    "Metadata",
    "close",
  ])("shutdown delivers trailing results before %s exactly once", async (terminal) => {
    const conn = new DeepgramConnection("last-words", 0);
    conn.sendAudio(Buffer.alloc(1024));
    await tick(1);
    const socket = createdSockets[0] as ManualLiveSocket;
    const end = mock(() => undefined);
    Object.assign(socket, { sendCloseStream: end });
    socket.emit("open");
    const first = conn.close();
    const second = conn.close();
    conn.sendAudio(Buffer.alloc(1024));
    expect(socket.sent).toBe(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledWith({ type: "CloseStream" });
    socket.emit("message", { ...finalResult(0), speech_final: false });
    if (terminal === "Metadata") {
      socket.emit("message", { type: "Metadata" });
    } else {
      socket.emit("close", { code: 1000 });
    }
    await Promise.all([first, second]);
    socket.emit("message", finalResult(2));
    expect(published.map((x) => x.result.transcript)).toEqual([
      "hello world today",
    ]);
    expect(socket.closed).toBe(true);
    expect(createdSockets).toHaveLength(1);
  });

  test("a final during handshake drains queued frames before requesting shutdown", async () => {
    const conn = new DeepgramConnection("handshake", 0);
    conn.sendAudio(Buffer.alloc(1024));
    await tick(1);
    const socket = createdSockets[0] as ManualLiveSocket;
    const end = mock(() => socket.sent);
    Object.assign(socket, { sendCloseStream: end });
    const done = conn.close();
    socket.emit("open");
    socket.emit("message", finalResult(0));
    socket.emit("message", { type: "Metadata" });
    await done;
    expect(end.mock.results[0]?.value).toBe(1);
    expect(published).toHaveLength(1);
  });

  test("a silent peer cannot block shutdown or publish after the deadline", async () => {
    const conn = new DeepgramConnection("deadline", 0);
    conn.sendAudio(Buffer.alloc(1024));
    await tick(1);
    const socket = createdSockets[0] as ManualLiveSocket;
    Object.assign(socket, { sendCloseStream: mock(() => undefined) });
    socket.emit("open");
    jest.useFakeTimers();
    try {
      const done = conn.close();
      jest.advanceTimersByTime(3000);
      await done;
      expect(socket.closed).toBe(true);
      socket.emit("message", finalResult(0));
      expect(published).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a buffered correction stays with its speaker across another person's interim speech", async () => {
    const conn = new DeepgramConnection("test-session", 1);
    conn.sendAudio(Buffer.alloc(1024));
    await tick(10);
    const socket = createdSockets[0] as ManualLiveSocket;
    socket.emit("open");
    const say = (
      speaker: number,
      transcript: string,
      start: number,
      final: boolean,
      endpoint: boolean
    ) =>
      socket.emit("message", {
        ...finalResult(start, 0.25),
        is_final: final,
        speech_final: endpoint,
        channel: {
          alternatives: [
            {
              transcript,
              words: [{ speaker, word: transcript, start, end: start + 0.25 }],
            },
          ],
        },
      });

    say(0, "Offer 25% off.", 0, true, true);
    say(1, "Sorry.", 0.25, true, false);
    say(1, "I meant", 0.5, false, false);
    say(0, "Okay", 0.5, false, false);
    say(0, "Okay.", 0.5, true, true);
    await tick(5);
    expect(
      published.map(({ result }) => [
        result.diarizationIndex,
        result.isFinal,
        result.transcript,
      ])
    ).toEqual([
      [1000, true, "Offer 25% off."],
      [1001, false, "Sorry. I meant"],
      [1000, false, "Okay"],
      [1001, true, "Sorry."],
      [1000, true, "Okay."],
    ]);
  });
  test("empty endpoint delivers previously finalized speech exactly once", async () => {
    const conn = new DeepgramConnection("test-session", 0);
    const pending = conn.sendAudio(Buffer.alloc(1024));
    await tick(10);
    const socket = createdSockets[0] as ManualLiveSocket;
    socket.emit("open");
    await pending;
    socket.emit("message", { ...finalResult(0), speech_final: false });
    const endpoint = {
      ...finalResult(2),
      channel: { alternatives: [{ transcript: "" }] },
    };
    socket.emit("message", endpoint);
    socket.emit("message", endpoint);
    await tick(10);
    expect(published.map((item) => item.result.transcript)).toEqual([
      "hello world today",
    ]);
  });

  test("a Finalize acknowledgement commits the provider final once, even without a speech endpoint", async () => {
    const conn = new DeepgramConnection("test-session", 1);
    conn.sendAudio(Buffer.alloc(1024));
    await tick(10);
    const socket = createdSockets[0] as ManualLiveSocket;
    socket.emit("open");
    const result = {
      ...finalResult(0),
      from_finalize: true,
      speech_final: false,
    };
    socket.emit("message", { ...result, is_final: false });
    await tick(5);
    expect(published.filter((p) => p.result.isFinal)).toHaveLength(0);
    socket.emit("message", result);
    await tick(5);
    expect(published.filter((p) => p.result.isFinal)).toHaveLength(1);
    socket.emit("message", {
      ...finalResult(2),
      channel: { alternatives: [{ transcript: "" }] },
    });
    socket.emit("message", { ...finalResult(2), speech_final: false });
    socket.emit("message", {
      ...result,
      start: 4,
      channel: { alternatives: [{ transcript: "" }] },
    });
    await tick(5);
    expect(published.filter((p) => p.result.isFinal)).toHaveLength(2);
  });

  test.each([
    "voice",
    "revision",
    "changed final",
    "speaker",
    "buffered",
    "buffered interruption",
    "unchanged",
  ])("a commercial confirmation must still match the speaker's uninterrupted clause (%s)", async (change) => {
    const conn = new DeepgramConnection("test-session", 0, false);
    Object.assign(conn, {
      cue: new CueEndpoint({ commercial: true, transitions: false }),
    });
    const voice = Buffer.alloc(1024, 20);
    for (let i = 0; i < 12; i++) {
      conn.sendAudio(voice);
    }
    await tick(10);
    const socket = createdSockets[0] as ManualLiveSocket;
    socket.sendFinalize = () => {
      socket.finalized++;
    };
    socket.emit("open");
    const promise = "We guarantee delivery by Friday.";
    const say = (text: string, final: boolean, ack = false, end = false) =>
      socket.emit("message", {
        ...finalResult(end ? 0.6 : 0, 0.384),
        channel: {
          alternatives: [
            {
              transcript: text,
              confidence: 0.95,
              words: [{ speaker: change === "speaker" && final ? 1 : 0 }],
            },
          ],
        },
        is_final: final,
        from_finalize: ack,
        speech_final: end,
      });
    say(promise, false);
    for (let i = 0; i < 6; i++) {
      conn.sendAudio(Buffer.alloc(1024));
    }
    await tick(5);
    expect(socket.finalized).toBe(1);
    if (change === "voice") {
      conn.sendAudio(voice);
    }
    if (change === "revision") {
      say(`${promise} Unless`, false);
    }
    const confirmed =
      change === "changed final" ? "We guarantee delivery by Monday." : promise;
    if (change.startsWith("buffered")) {
      say(confirmed, true);
      if (change === "buffered interruption") {
        conn.sendAudio(voice);
      }
      say("", true, true);
    } else {
      say(confirmed, true, true);
    }
    await tick(5);
    const finals = () =>
      published.filter((p) => p.result.isFinal).map((p) => p.result.transcript);
    if (change === "unchanged" || change === "buffered") {
      expect(finals()).toEqual([confirmed]);
      return;
    }
    expect(finals()).toEqual([]);
    say("Unless the order changes.", true, false, true);
    await tick(5);
    expect(finals()).toEqual([`${confirmed} Unless the order changes.`]);
  });

  test("first generation uses the client stream anchor plus dropped audio", async () => {
    const conn = new DeepgramConnection("test-session", 0);
    conn.setAudioStreamStart(1_000_000);

    const pendings = Array.from({ length: 262 }, () =>
      conn.sendAudio(Buffer.alloc(1024))
    );
    await tick(10);
    (createdSockets[0] as ManualLiveSocket).emit("open");
    await Promise.all(pendings);

    (createdSockets[0] as ManualLiveSocket).emit("message", finalResult(10));
    await tick(10);

    expect(published.length).toBe(1);
    expect(published[0]?.result.speechTimestamp).toBe(1_010_192);
    expect(published[0]?.channel).toBe("meeting.stt.final.test-session");
  });

  test.each([
    0, 1, 2, 3, 4, 5,
  ])("a confirmed deferral arriving after %i quiet frames finishes once without Finalize", async (frames) => {
    const conn = new DeepgramConnection("test-session", 1, true);
    conn.sendAudio(Buffer.alloc(1024, 20));
    await tick(10);
    const socket = createdSockets.at(-1) as ManualLiveSocket;
    socket.emit("open");
    for (let i = 0; i < frames; i++) {
      conn.sendAudio(Buffer.alloc(1024));
    }
    const text = "We should discuss this separately.";
    socket.emit("message", {
      ...finalResult(0, 0.032),
      channel: { alternatives: [{ transcript: text }] },
      speech_final: false,
    });
    if (frames < 4) {
      await tick(5);
      expect(published).toHaveLength(0);
      for (let i = frames; i < 4; i++) {
        conn.sendAudio(Buffer.alloc(1024));
      }
    }
    await tick(5);
    expect(published.map((r) => r.result.transcript)).toEqual([text]);
    socket.emit("message", { type: "UtteranceEnd" });
    await tick(5);
    expect(published).toHaveLength(1);
    expect(socket.finalized).toBe(0);
  });

  test("an optional finalize failure cannot replay PCM or publish interim words as a final", async () => {
    for (const enabled of [false, true]) {
      const conn = new DeepgramConnection("test-session", 1, enabled);
      for (let i = 0; i < 12; i++) {
        conn.sendAudio(Buffer.alloc(1024, 20));
      }
      await tick(10);
      const socket = createdSockets.at(-1) as ManualLiveSocket;
      socket.emit("open");
      socket.emit("message", {
        ...finalResult(0, 0.384),
        channel: { alternatives: [{ transcript: "Let's take this offline." }] },
        speech_final: false,
        is_final: false,
      });
      for (let i = 0; i < 6; i++) {
        conn.sendAudio(Buffer.alloc(1024));
      }
      await tick(10);
      expect(socket.finalized).toBe(Number(enabled));
      expect(socket.sent).toBe(18);
      expect(published.filter((r) => r.result.isFinal)).toHaveLength(0);
    }
  });

  test("delivers transcript locally when the embedded runtime is listening", async () => {
    const received: string[] = [];
    const unsubscribe = subscribeLocalEvents((channel) => {
      received.push(channel);
    });
    try {
      const conn = new DeepgramConnection("test-session", 0);
      const pending = conn.sendAudio(Buffer.alloc(1024));
      await tick(10);
      (createdSockets[0] as ManualLiveSocket).emit("open");
      await pending;
      (createdSockets[0] as ManualLiveSocket).emit("message", finalResult(1));
      await tick(10);
      expect(received).toEqual(["meeting.stt.final.test-session"]);
      expect(published).toHaveLength(1);
    } finally {
      unsubscribe();
    }
  });

  test("anchor is re-derived from server time after reconnect", async () => {
    const conn = new DeepgramConnection("test-session", 0);
    // Stale client anchor from long ago: must not leak into the new socket.
    conn.setAudioStreamStart(1_000_000);

    const firstSend = conn.sendAudio(Buffer.alloc(1024));
    await tick(10);
    const first = createdSockets[0] as ManualLiveSocket;
    first.emit("open");
    await firstSend;

    first.emit("close", { code: 1006 });
    await tick(250);
    expect(createdSockets.length).toBe(2);
    const second = createdSockets[1] as ManualLiveSocket;
    second.emit("open");
    await conn.sendAudio(Buffer.alloc(1024));

    second.emit("message", finalResult(5));
    await tick(10);

    const finals = published.filter((p) => p.result.isFinal);
    expect(finals.length).toBe(1);
    const speechTs = finals[0]?.result.speechTimestamp ?? 0;
    // Near now (+5 s Deepgram offset, minus clamped transit estimate):
    // proving the stale 1_000_000 anchor was abandoned.
    expect(Math.abs(speechTs - 1_005_000)).toBeGreaterThan(60_000);
    expect(speechTs).toBeGreaterThan(Date.now() - 10_000);
    expect(speechTs).toBeLessThan(Date.now() + 10_000);
  });

  test("a replacement owner starts after locally reserved speakers and never wraps at 1999", async () => {
    const conn = new DeepgramConnection("test-session", 1);
    conn.reserveSpeakers(998);
    conn.sendAudio(Buffer.alloc(1024));
    await tick(10);
    const socket = createdSockets[0] as ManualLiveSocket;
    socket.emit("open");
    for (const raw of [0, 1, 2, 0]) {
      socket.emit("message", {
        ...finalResult(0),
        channel: {
          alternatives: [
            {
              transcript: "hello",
              words: [{ word: "hello", speaker: raw, start: 0, end: 0.25 }],
            },
          ],
        },
      });
    }
    await tick(5);
    expect(published.map((p) => p.result.diarizationIndex)).toEqual([
      1998, 1999, 1999, 1998,
    ]);
  });
  test("a new provider stream cannot reuse a named voice number", async () => {
    const conn = new DeepgramConnection("test-session", 1);
    const say = (raw: number) => ({
      ...finalResult(0),
      channel: {
        alternatives: [
          {
            transcript: "hello",
            words: [{ word: "hello", speaker: raw, start: 0, end: 0.25 }],
          },
        ],
      },
    });
    conn.sendAudio(Buffer.alloc(1024));
    await tick(10);
    const first = createdSockets[0] as ManualLiveSocket;
    first.emit("open");
    first.emit("message", say(0));
    first.emit("message", say(3));
    first.emit("close", { code: 1006 });
    await tick(260);
    const second = createdSockets[1] as ManualLiveSocket;
    second.emit("open");
    second.emit("message", { ...say(0), is_final: false });
    second.emit("message", say(0));
    second.emit("message", say(999));
    second.emit("message", say(10_000));
    await tick(5);
    expect(published.map((p) => p.result.diarizationIndex)).toEqual([
      1000, 1003, 1004, 1004, 1999, 1999,
    ]);
  });
});

test("word evidence survives buffering and a voice switch without entering the public transcript", async () => {
  createdSockets.length = 0;
  const events: { raw: string; evidence: unknown }[] = [];
  const stop = subscribeLocalEvents((_channel, raw, evidence) => {
    events.push({ raw, evidence });
  });
  try {
    const conn = new DeepgramConnection("word-test", 1, false, true);
    const pending = conn.sendAudio(Buffer.alloc(1024));
    await tick(10);
    const socket = createdSockets[0] as ManualLiveSocket;
    socket.emit("open");
    await pending;
    const amount = {
      speaker: 0,
      word: "one-fifteen",
      punctuated_word: "$1.15",
      start: 0,
      end: 0.25,
      confidence: 0.48,
    };
    socket.emit("message", {
      ...finalResult(0, 0.25),
      speech_final: false,
      channel: {
        alternatives: [
          { transcript: "$1.15", confidence: 0.99, words: [amount] },
        ],
      },
    });
    socket.emit("message", {
      ...finalResult(0.25, 0.5),
      channel: {
        alternatives: [
          {
            transcript: "per unit. No.",
            confidence: 0.98,
            words: [
              {
                word: "each",
                punctuated_word: "each.",
                speaker: 0,
                start: 0.25,
                end: 0.5,
                confidence: 0.92,
              },
              {
                word: "no",
                punctuated_word: "No.",
                speaker: 1,
                start: 0.5,
                end: 0.75,
                confidence: 0.95,
              },
            ],
          },
        ],
      },
    });
    await tick(5);
    expect(events.map((e) => JSON.parse(e.raw).transcript)).toEqual([
      "$1.15 each.",
      "No.",
    ]);
    expect(events[0]?.raw).not.toContain("one-fifteen");
    expect(events[0]?.evidence ?? null).toMatchObject({
      complete: true,
      parts: [
        {
          text: "$1.15",
          words: [
            {
              raw: "one-fifteen",
              formatted: "$1.15",
              confidence: 0.48,
              startSample: 0,
              endSample: 4000,
            },
          ],
        },
        {
          text: "each.",
          words: [{ raw: "each", startSample: 4000, endSample: 8000 }],
        },
      ],
    });
    expect(events[1]?.evidence).toMatchObject({
      parts: [
        {
          text: "No.",
          words: [{ raw: "no", startSample: 8000, endSample: 12_000 }],
        },
      ],
    });
  } finally {
    stop();
  }
});

test("baseline connections never attach word evidence to local deliveries", async () => {
  createdSockets.length = 0;
  const attached: unknown[] = [];
  const stop = subscribeLocalEvents((_channel, _raw, evidence) => {
    attached.push(evidence);
  });
  try {
    const conn = new DeepgramConnection("baseline", 0, false);
    const pending = conn.sendAudio(Buffer.alloc(1024));
    await tick(10);
    const socket = createdSockets[0] as ManualLiveSocket;
    socket.emit("open");
    await pending;
    socket.emit("message", finalResult(0));
    await tick(5);
    expect(attached).toEqual([undefined]);
  } finally {
    stop();
  }
});

test("sequenced silent samples after a final revoke on restart without changing the published transcript", async () => {
  createdSockets.length = 0;
  const conn = new DeepgramConnection("silence-hint", 0, false, true);
  Object.assign(conn, {
    cue: new CueEndpoint({ commercial: true, transitions: false }),
  });
  const tokens: { readonly ms: number }[] = [];
  const payloads: string[] = [];
  const stop = subscribeLocalEvents((_channel, raw, evidence) => {
    if (evidence?.silence) {
      tokens.push(evidence.silence);
      payloads.push(raw);
    }
  });
  try {
    conn.sendAudio(Buffer.alloc(1024, 20), 0);
    await tick(10);
    const socket = createdSockets[0] as ManualLiveSocket;
    socket.emit("open");
    for (let i = 1; i < 21; i++) {
      conn.sendAudio(Buffer.alloc(1024), i);
    }
    socket.emit("message", {
      ...finalResult(0, 0.032),
      channel: {
        alternatives: [
          {
            transcript: "$20.",
            confidence: 0.99,
            words: [
              {
                speaker: 0,
                word: "twenty",
                punctuated_word: "$20.",
                start: 0,
                end: 0.032,
                confidence: 0.99,
              },
            ],
          },
        ],
      },
    });
    await tick(5);
    expect(tokens[0]?.ms).toBe(640);
    expect(payloads[0]).not.toContain('"silence"');
    conn.sendAudio(Buffer.alloc(1024), 21);
    expect(tokens[0]?.ms).toBe(672);
    conn.sendAudio(Buffer.alloc(1024, 10), 22);
    expect(tokens[0]?.ms).toBe(0);
  } finally {
    stop();
    await conn.close();
  }
});
