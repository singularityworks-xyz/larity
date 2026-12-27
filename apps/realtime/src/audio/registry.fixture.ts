import { mock } from "bun:test";
import { strict as assert } from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { frameBytes } from "@larity/contracts/audio";

const scenario = process.argv[2];
const scope = { meetingId: "meeting", orgId: "org" };
const id = "session";
const started = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
let claims = 0;
let destroyed = 0;
let renewals = 0;
let stored = 0;
let sealed = 0;
let uploads = 0;
const ledger = Promise.withResolvers<void>();
let stt = false;
let tick: () => void = () => assert.fail("Heartbeat was never installed");
globalThis.setInterval = ((callback: () => void) => {
  tick = callback;
  return setTimeout(() => undefined, 60_000).unref();
}) as typeof setInterval;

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
    if (scenario === "late heartbeat") {
      started.resolve();
      await release.promise;
    }
    return scenario === "lease loss" ? undefined : "DRAINING";
  },
  sealMeeting: () => {
    sealed++;
    return true;
  },
  recordSegment: () => {
    stored++;
    return true;
  },
}));
mock.module("@larity/infra/s3", () => ({
  createS3Client: () => ({
    send: async () => {
      uploads++;
      if (
        (scenario === "one failed channel" ||
          scenario === "failed shutdown upload") &&
        uploads === 1
      ) {
        throw new Error("first upload failed");
      }
      started.resolve();
      await release.promise;
      assert.equal(destroyed, 0);
    },
    destroy: () => {
      destroyed++;
    },
  }),
  getS3Config: () => ({ bucket: "test" }),
  PutObjectCommand: class {},
}));
mock.module("@larity/stt", () => ({
  sessionManager: {
    hasSession: () => stt,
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

switch (scenario) {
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
