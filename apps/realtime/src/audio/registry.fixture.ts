import { mock } from "bun:test";
import { strict as assert } from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { encodeAudio, frameBytes } from "@larity/contracts/audio";

import { redisKeys } from "@larity/db/redis/keys";
import { TTL } from "@larity/db/redis/ttl";
import type { RealtimeSocket } from "../transport/types";

const scenario = process.argv[2];
const scope = { meetingId: "meeting", orgId: "org" };
const id = "session";
const started = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
let claims = 0;
let destroyed = 0;
let created = 0;
const signals: AbortSignal[] = [];
let renewals = 0;
let stored = 0;
let sealed = 0;
let samples: number[] = [];
interface WrittenSegment {
  channel: number;
  kind: string;
  lengthSamples: number;
  offsetSamples: bigint;
}
const missing: WrittenSegment[] = [];
let uploads = 0;
const bodies: Buffer[] = [];
const ledger = Promise.withResolvers<void>();
let stt = false;
let tick: () => void = () => assert.fail("Heartbeat was never installed");
globalThis.setInterval = ((callback: () => void) => {
  tick = callback;
  return setTimeout(() => undefined, 60_000).unref();
}) as typeof setInterval;

let cacheResult: number | Error | Promise<number> = 1;
const cacheKeys: string[] = [];
const sessionKey = redisKeys.meetingSession(id);
mock.module("@larity/db/redis", () => ({
  TTL,
  redis: {
    eval(
      _script: string,
      count: number,
      key: string,
      ttl: number,
      ...args: string[]
    ) {
      assert.equal(count, 1);
      assert.equal(ttl, 14_400);
      cacheKeys.push(key);
      if (key === sessionKey) {
        assert.deepEqual(args, [id, scope.meetingId, "host"]);
        return cacheResult instanceof Error
          ? Promise.reject(cacheResult)
          : Promise.resolve(cacheResult);
      }
      return Promise.resolve(1);
    },
  },
}));
mock.module("@larity/db/client", () => ({
  prisma: {
    meetingRuntime: {
      findMany: () => [
        {
          sessionId: id,
          meetingId: scope.meetingId,
          meeting: { client: { orgId: scope.orgId } },
        },
      ],
    },
  },
}));
mock.module("@larity/db/meeting-runtime", () => ({
  currentAlertContract: () => "baseline-v1",
  claimMeeting: async (candidate: typeof scope, owner: string) => {
    claims++;
    if (scenario === "abandoned meeting") {
      started.resolve();
      await release.promise;
    }
    return { ...candidate, owner, generation: 3 };
  },
  recordingCheckpoint: () => ({
    state: scenario === "drain on takeover" ? "DRAINING" : "LIVE",
    mic: 0n,
    system: 0n,
  }),
  reservedRemoteSpeakers: async () => {
    if (scenario === "failed takeover") {
      started.resolve();
      await release.promise;
      throw new Error("speaker load failed");
    }
    return 2;
  },
  drainMeeting: () => true,
  renewOwnership: async () => {
    renewals++;
    if (scenario === "owner cache") {
      return "LIVE";
    }
    if (scenario === "late heartbeat") {
      started.resolve();
      await release.promise;
    }
    return scenario === "lease loss" || scenario === "lease loss during end"
      ? undefined
      : "DRAINING";
  },
  sealMeeting: (_lease: unknown, manifest: { finalSamples: number[] }) => {
    samples = manifest.finalSamples;
    sealed++;
    return true;
  },
  recordSegment: (_lease: unknown, segment: WrittenSegment) => {
    if (segment.kind === "gap") {
      missing.push(segment);
    }
    stored++;
    return true;
  },
}));
mock.module("@larity/infra/s3", () => ({
  createS3Client: () => {
    created++;
    return {
      send: async (
        _command: unknown,
        { abortSignal }: { abortSignal: AbortSignal }
      ) => {
        signals.push(abortSignal);
        uploads++;
        if (
          (scenario === "one failed channel" ||
            scenario === "failed shutdown upload" ||
            scenario === "lease loss during end" ||
            scenario === "failed audio end" ||
            scenario === "failed incomplete end" ||
            scenario === "leave during failed end") &&
          uploads === 1
        ) {
          throw new Error("first upload failed");
        }
        started.resolve();
        await release.promise;
        if (scenario !== "lease loss during end") {
          assert.equal(destroyed, 0);
        }
      },
      destroy: () => {
        destroyed++;
      },
    };
  },
  getS3Config: () => ({ bucket: "test" }),
  PutObjectCommand: class {
    constructor({ Body }: { Body: Buffer }) {
      if (scenario === "paced cancellation") {
        bodies.push(Body);
      }
    }
  },
}));
mock.module("../events/redis/publisher", () => ({
  publishParticipantRoleChange: async () => undefined,
  publishVadSignal: async () => undefined,
}));
mock.module("@larity/stt", () => ({
  sessionManager: {
    hasSession: () => stt,
    sendAudio: () => undefined,
    createSession: () => {
      stt = true;
      return true;
    },
    closeSession: () => {
      stt = false;
    },
    reserveRemoteSpeakers: () => undefined,
  },
}));
mock.module("meeting-mode", () => ({
  abandonLiveAnalysis: () => undefined,
  releaseCommitments: () => undefined,
  resumeLiveAnalysis: async () => {
    if (
      [
        "restoring analysis",
        "drain on takeover",
        "drain during restore",
        "failed startup drain",
      ].includes(scenario ?? "")
    ) {
      started.resolve();
      await release.promise;
    }
  },
}));
mock.module("./finalize", () => ({
  finalizeSession: async () => {
    if (scenario === "shutdown during drain") {
      await ledger.promise;
    }
    if (scenario === "failed ledger" || scenario === "failed startup drain") {
      throw new Error("ledger unavailable");
    }
    return { commitments: [], revisions: [] };
  },
}));

const {
  admitHost,
  closeRecording,
  getRecording,
  lost,
  recover,
  startRecovery,
  transcriptLease,
} = await import("./registry");

async function sendAudioEnd(complete = true, nextSequence = [1, 1]) {
  const { addConnection } = await import("../sessions/session");
  const { onMessage } = await import("../transport/on-message");
  assert(await admitHost(id, scope));
  const closed: (number | undefined)[] = [];
  const recorded: number[] = [];
  const finalized: string[] = [];
  const ws: RealtimeSocket = {
    data: {
      userId: "host",
      sessionId: id,
      role: "host",
      orgId: scope.orgId,
      connectedAt: 1,
      lastFrameTs: 1,
      name: "",
    },
    close: (code) => closed.push(code),
    send(raw) {
      const ack = JSON.parse(String(raw));
      if (ack.type === "session_finalized") {
        assert.equal(sealed, 1);
        finalized.push(ack.sessionId);
        return;
      }
      assert.equal(ack.type, "audio_recorded");
      recorded[ack.channel] = ack.nextSequence;
    },
  };
  addConnection(id, ws);
  const frame = (channel: 0 | 1, sequence: number) =>
    onMessage(
      ws,
      encodeAudio(channel, sequence, Date.now(), new Uint8Array(frameBytes))
    );
  frame(0, 0);
  frame(1, 0);
  onMessage(ws, { type: "audio_end", nextSequence, complete });
  await started.promise;
  await nextTurn();
  return {
    closed,
    recorded,
    finalized,
    frame,
    end: (nextSequence: number[]) =>
      onMessage(ws, { type: "audio_end", nextSequence, complete: true }),
  };
}

switch (scenario) {
  case "owner cache": {
    const { addConnection } = await import("../sessions/session");
    let cacheClock = 0;
    performance.now = () => cacheClock;
    assert(await admitHost(id, scope));
    const heartbeat = async (count = 1) => {
      for (let i = 0; i < count; i++) {
        cacheClock += 5000;
        tick();
        await nextTurn();
      }
      assert(getRecording(id));
    };
    await heartbeat();
    const ws: RealtimeSocket = {
      data: {
        userId: "host",
        sessionId: id,
        role: "host",
        orgId: scope.orgId,
        connectedAt: 1,
        lastFrameTs: 1,
        name: "",
        membershipCheck: Symbol("checking"),
      },
      close: () => undefined,
      send: () => undefined,
    };
    addConnection(id, ws);
    await heartbeat();
    assert.deepEqual(cacheKeys, []);
    ws.data.membershipCheck = undefined;
    await heartbeat();
    const expected = [
      sessionKey,
      redisKeys.meetingToSession(scope.meetingId),
      redisKeys.meetingContext(id),
      redisKeys.sessionConfig(id),
    ].sort();
    assert.deepEqual(cacheKeys.splice(0).sort(), expected);
    // One attempt per quarter-hour through the full four-hour run.
    for (let i = 0; i < 16; i++) {
      await heartbeat(179);
      assert.equal(cacheKeys.length, 0);
      await heartbeat();
      assert.deepEqual(cacheKeys.splice(0).sort(), expected);
    }
    cacheResult = new Error("offline");
    await heartbeat(180);
    assert.deepEqual(cacheKeys.splice(0), [sessionKey]);
    cacheResult = 1;
    await heartbeat(12);
    assert.deepEqual(cacheKeys.splice(0).sort(), expected);
    // A terminal or missing hash may not extend the other keys.
    cacheResult = 0;
    await heartbeat(180);
    assert.deepEqual(cacheKeys.splice(0), [sessionKey]);
    // A delayed Redis reply must not block SQL renewal or revive a closed owner.
    const pending = Promise.withResolvers<number>();
    cacheResult = pending.promise;
    await heartbeat(400);
    assert.deepEqual(cacheKeys.splice(0), [sessionKey]);
    await closeRecording(id);
    pending.resolve(1);
    await nextTurn();
    assert.equal(cacheKeys.length, 0);
    assert.equal(sealed, 1);
    break;
  }
  case "paced cancellation": {
    const rooms = ["first", "second", "third"];
    for (const name of rooms) {
      assert(await admitHost(name, { ...scope, meetingId: name }));
    }
    const pcm = Buffer.alloc(frameBytes);
    const draining = rooms.map((name, index) => {
      const room = getRecording(name);
      assert(room);
      for (const channel of [0, 1] as const) {
        for (let seq = 0; seq < 64; seq++) {
          pcm.fill(index * 2 + channel + seq);
          room.recording.append(channel, seq, pcm);
        }
      }
      return room.recording.flush();
    });
    pcm.fill(255);
    const last = getRecording("third");
    assert(last);
    const cancelled = assert.rejects(
      draining[2] ?? assert.fail("missing third upload")
    );
    await started.promise;
    const immediate = uploads;
    lost("third", last, new Error("lease expired"));
    release.resolve();
    await Promise.all([draining[0], draining[1], cancelled]);
    assert.equal(immediate, 4);
    assert.equal(uploads, 4);
    assert.equal(stored, 4);
    for (const [i, body] of bodies.entries()) {
      assert.equal(body.length, 64 * frameBytes);
      assert.equal(body[0], i);
      assert.equal(body.at(-1), i + 63);
    }
    await Promise.all([closeRecording("first"), closeRecording("second")]);
    assert.equal(destroyed, 1);
    break;
  }
  case "independent uploads": {
    const other = { meetingId: "m2", orgId: "org-2" };
    assert(await admitHost(id, scope));
    assert(await admitHost("second", other));
    const first = getRecording(id);
    const second = getRecording("second");
    assert(first && second);
    assert.equal(created, 1);
    first.recording.append(0, 0, Buffer.alloc(frameBytes));
    second.recording.append(1, 0, Buffer.alloc(frameBytes));
    const abandoned = assert.rejects(first.recording.flush());
    const remaining = second.recording.flush();
    await nextTurn();
    assert.equal(uploads, 2);
    lost(id, first, new Error("lost lease"));
    assert.equal(destroyed, 0);
    assert.deepEqual(
      signals.map((s) => s.aborted),
      [true, false]
    );
    release.resolve();
    await abandoned;
    await remaining;
    assert.equal(stored, 1);
    assert.equal(first.committed[0], 0);
    assert.equal(second.committed[1], 1);
    await closeRecording("second");
    assert.equal(destroyed, 1);
    assert(await admitHost("third", scope));
    assert.equal(created, 2);
    await closeRecording("third");
    assert.equal(destroyed, 2);
    break;
  }
  case "failed audio end":
  case "failed incomplete end":
  case "leave during failed end": {
    const { closed, recorded } = await sendAudioEnd(
      scenario !== "failed incomplete end"
    );
    assert.equal(uploads, 2);
    assert.equal(destroyed, 0);
    assert.equal(getRecording(id), undefined);
    assert.deepEqual(closed, []);
    const leaving =
      scenario === "leave during failed end"
        ? assert.rejects(closeRecording(id), /first upload failed/)
        : undefined;
    release.resolve();
    await leaving;
    await nextTurn();
    assert.equal(stored, 1);
    assert.equal(recorded[0], undefined);
    assert.equal(recorded[1], 1);
    assert.deepEqual(closed, [1013]);
    assert.equal(destroyed, 1);
    assert.equal(sealed, 0);
    break;
  }
  case "incomplete tail":
  case "late incomplete tail": {
    const { closed, recorded, frame } = await sendAudioEnd(false, [4, 3]);
    const late = scenario === "late incomplete tail";
    if (late) {
      for (let sequence = 1; sequence <= 4; sequence++) {
        frame(0, sequence);
      }
      frame(1, 1);
    }
    release.resolve();
    await nextTurn();
    assert.deepEqual(recorded, [1, 1]);
    assert.equal(missing.length, 0);
    await Promise.all([closeRecording(id), closeRecording(id)]);
    assert.deepEqual(closed, []);
    assert.equal(sealed, 1);
    assert.deepEqual(recorded, [late ? 5 : 4, 3]);
    assert.deepEqual(samples, [late ? 2560 : 2048, 1536]);
    assert.deepEqual(
      missing.map((s) => [s.channel, s.offsetSamples, s.lengthSamples]).sort(),
      late
        ? [[1, 1024n, 512]]
        : [
            [0, 512n, 1536],
            [1, 512n, 1024],
          ]
    );
    break;
  }
  case "invalid second audio end": {
    const { closed, recorded, end } = await sendAudioEnd();
    end([0, 0]);
    assert.equal(destroyed, 0);
    const leaving = assert.rejects(
      closeRecording(id),
      /Invalid recording tail/
    );
    release.resolve();
    await leaving;
    assert.deepEqual(recorded, [1, 1]);
    assert.deepEqual(closed, [1013]);
    assert.equal(destroyed, 1);
    assert.equal(sealed, 0);
    break;
  }
  case "lease loss during end": {
    const { closed, recorded } = await sendAudioEnd();
    assert.equal(destroyed, 0);
    tick();
    await nextTurn();
    assert.equal(destroyed, 1);
    assert.deepEqual(closed, [1013]);
    release.resolve();
    await nextTurn();
    assert.equal(stored, 0);
    assert.deepEqual(recorded, []);
    assert.equal(sealed, 0);
    break;
  }
  case "successful audio end":
  case "late audio during end": {
    const { closed, recorded, finalized, frame } = await sendAudioEnd();
    const late = scenario === "late audio during end";
    if (late) {
      frame(0, 1);
    }
    if (!late) {
      tick();
      await nextTurn();
      assert.deepEqual(closed, []);
      assert.deepEqual(finalized, []);
    }
    const leaving = closeRecording(id);
    assert.equal(destroyed, 0);
    release.resolve();
    await leaving;
    assert.deepEqual(recorded, [late ? 2 : 1, 1]);
    assert.deepEqual(closed, []);
    assert.deepEqual(finalized, [id]);
    assert.equal(destroyed, 1);
    assert.equal(sealed, 1);
    break;
  }
  case "parallel scopes": {
    const results = await Promise.all([
      admitHost(id, scope),
      admitHost(id, scope),
      admitHost(id, { ...scope, orgId: "other" }),
      admitHost(id, { ...scope, meetingId: "other" }),
    ]);
    await closeRecording(id);
    assert.deepEqual(results, [true, true, false, false]);
    assert.equal(claims, 1);
    break;
  }
  case "abandoned meeting": {
    const recovery = recover();
    await started.promise;
    const simultaneous = admitHost(id, scope);
    release.resolve();
    await recovery;
    assert.equal(await simultaneous, false);
    assert.equal(claims, 1);
    assert.equal(sealed, 1);
    break;
  }
  case "failed takeover":
  case "restoring analysis":
  case "drain on takeover":
  case "drain during restore": {
    const admission = admitHost(id, scope);
    await started.promise;
    const other = admitHost(id, scope);
    const available = Boolean(getRecording(id));
    assert.equal(transcriptLease(id).generation, 3);
    if (scenario === "drain during restore") {
      tick();
      await nextTurn();
      assert.equal(sealed, 0);
    }
    release.resolve();
    const results = await Promise.all([admission, other]);
    const canJoin = scenario === "restoring analysis";
    if (canJoin) {
      assert(getRecording(id));
      await closeRecording(id);
    }
    assert.deepEqual(
      { available, results },
      { available: false, results: [canJoin, canJoin] }
    );
    assert.equal(destroyed, 1);
    assert.equal(sealed, scenario === "failed takeover" ? 0 : 1);
    assert(!stt || canJoin);
    break;
  }
  case "failed startup drain": {
    const admission = admitHost(id, scope);
    await started.promise;
    const drain = closeRecording(id);
    release.resolve();
    await assert.rejects(drain, /ledger unavailable/);
    assert.equal(await admission, false);
    assert.equal(destroyed, 1);
    assert.equal(sealed, 0);
    break;
  }
  case "one failed channel":
  case "failed ledger":
  case "long drain": {
    assert(await admitHost(id, scope));
    const item = getRecording(id);
    assert(item);
    item.recording.append(0, 0, Buffer.alloc(frameBytes));
    if (scenario === "one failed channel") {
      item.recording.append(1, 0, Buffer.alloc(frameBytes));
    }
    if (scenario === "long drain") {
      tick();
      await started.promise;
      for (let i = 0; i < 4; i++) {
        tick();
        await nextTurn();
      }
      assert.equal(renewals, 5);
    }
    const result = closeRecording(id).then(
      () => "sealed",
      (error: Error) => error.message
    );
    await started.promise;
    await nextTurn();
    assert.equal(getRecording(id), undefined);
    assert.equal(destroyed, 0);
    assert.equal(transcriptLease(id).generation, 3);
    release.resolve();
    const expected = {
      "failed ledger": "ledger unavailable",
      "one failed channel": "first upload failed",
      "long drain": "sealed",
    };
    assert.equal(await result, expected[scenario]);
    assert.equal(stored, 1);
    assert.equal(item.committed[scenario === "one failed channel" ? 1 : 0], 1);
    assert.equal(destroyed, 1);
    assert.equal(sealed, scenario === "long drain" ? 1 : 0);
    break;
  }
  case "failed shutdown upload": {
    const stop = startRecovery();
    assert(await admitHost(id, scope));
    const item = getRecording(id);
    assert(item);
    item.recording.append(0, 0, Buffer.alloc(frameBytes));
    item.recording.append(1, 0, Buffer.alloc(frameBytes));
    const shutdown = assert.rejects(stop(), /recording.*failed/i);
    await started.promise;
    assert.equal(destroyed, 0);
    release.resolve();
    await shutdown;
    assert.equal(stored, 1);
    assert.equal(sealed, 0);
    assert.equal(destroyed, 1);
    break;
  }
  case "shutdown during drain": {
    const stop = startRecovery();
    assert(await admitHost(id, scope));
    const item = getRecording(id);
    assert(item);
    item.recording.append(0, 0, Buffer.alloc(frameBytes));
    let stopped = false;
    const shutdown = stop().then(() => {
      stopped = true;
    });
    await started.promise;
    const draining = closeRecording(id);
    release.resolve();
    await nextTurn();
    assert.equal(stopped, false);
    assert.equal(destroyed, 0);
    ledger.resolve();
    await Promise.all([shutdown, draining]);
    assert.equal(sealed, 1);
    assert.equal(destroyed, 1);
    break;
  }
  case "late admission": {
    const stop = startRecovery();
    const shutdown = stop();
    const late = await admitHost(id, scope);
    await shutdown;
    assert.equal(late, false);
    assert.equal(claims, 0);
    break;
  }
  case "late heartbeat": {
    assert(await admitHost(id, scope));
    tick();
    await started.promise;
    const expired = getRecording(id);
    assert(expired);
    lost(id, expired, new Error("lease expired"));
    assert(await admitHost(id, scope));
    release.resolve();
    await nextTurn();
    assert(getRecording(id));
    assert.equal(sealed, 0);
    await closeRecording(id);
    break;
  }
  case "lease loss": {
    assert(await admitHost(id, scope));
    const item = getRecording(id);
    assert(item);
    item.recording.append(0, 0, Buffer.alloc(frameBytes));
    const draining = closeRecording(id);
    await started.promise;
    tick();
    await nextTurn();
    assert.equal(destroyed, 1);
    assert.throws(() => transcriptLease(id));
    release.resolve();
    await assert.rejects(draining);
    assert.equal(sealed, 0);
    break;
  }
  default:
    throw new Error("Missing registry scenario");
}
