import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict";
import { prisma } from "@larity/db";
import {
  claimMeeting,
  drainMeeting,
  readTurnAnalysis,
  recordingCheckpoint,
  recordSegment,
  recordTurn,
  renewMeeting,
  saveTurnAnalysis,
  sealMeeting,
} from "@larity/db/meeting-runtime";

import { analysisStore } from "../../packages/meeting-mode/src/analysis/live/checkpoints";
import { verifyHistoryProbe, verifyLiveContext } from "./alerts/memory";
import { verifyReview } from "./alerts/review";
import { verifySealed } from "./alerts/sealed";
import { verifySpeakers } from "./alerts/speakers";

const url = new URL(process.env.DATABASE_URL);
strictEqual(url.hostname, "127.0.0.1");
strictEqual(url.password, "fixture");
const org = await prisma.org.create({
  data: { name: "Fixture", slug: crypto.randomUUID() },
});
try {
  const client = await prisma.client.create({
    data: { slug: "fixture", name: "Client", orgId: org.id },
  });
  await verifyHistoryProbe(client);
  await verifySpeakers(client);
  const meeting = await prisma.meeting.create({
    data: { title: "Fixture", clientId: client.id },
  });
  const scope = { meetingId: meeting.id, orgId: org.id };
  const where = { meetingId: meeting.id };
  const runtime = () => prisma.meetingRuntime.findUniqueOrThrow({ where });
  strictEqual(await claimMeeting({ ...scope, orgId: "other" }, "wrong"), null);
  const leases = await Promise.all(
    Array.from({ length: 12 }, (_, i) => claimMeeting(scope, `node-${i}`))
  );
  const winners = leases.filter(Boolean);
  strictEqual(winners.length, 1);
  const [first] = winners;
  strictEqual(first.generation, 1);
  strictEqual(await renewMeeting(first), true);
  const sessionId = crypto.randomUUID();
  await prisma.meetingRuntime.update({ where, data: { sessionId } });
  await verifyLiveContext({ ...scope, sessionId, clientId: client.id });
  const turn = {
    sessionId,
    turnId: "t",
    revision: 1,
    channel: 1,
    offsetSamples: 0,
    lengthSamples: 512,
    text: "कल तक",
    speaker: {
      kind: "unknown",
      type: "EXTERNAL",
      speakerId: "e",
      name: "Speaker",
      confidence: 0,
      isCurrentUser: false,
      diarizationIndices: [1],
      speechTimestamp: 1234,
    },
  };
  await Promise.all([
    recordTurn(first, turn, true),
    recordTurn(first, turn, true),
  ]);
  const read = (lease) => readTurnAnalysis(lease, sessionId);
  const [created] = await read(first);
  deepStrictEqual(created.analysis, {
    version: 1,
    state: "pending",
    attempt: 0,
  });
  const retryClaims = [
    {
      claimIndex: 0,
      category: "self_contradiction",
      targetUserId: "fixture-owner",
    },
  ];
  const delayed = {
    state: "deferred",
    attempt: 1,
    reason: "incomplete",
    retryClaims,
  };
  let sourceRevision = 1;
  const write = (lease, checkpoint, id = sessionId) =>
    saveTurnAnalysis(lease, id, turn.turnId, checkpoint, sourceRevision);
  const initial = analysisStore(first, sessionId);
  const [pendingTurn] = await initial.load(true);
  strictEqual(
    await initial.save(pendingTurn.utterance, { ...delayed, version: 1 }),
    true
  );
  deepStrictEqual(
    (await initial.load(true))[0].checkpoint.retryClaims,
    retryClaims
  );
  strictEqual(await write(first, delayed), true);
  strictEqual(await write(first, { ...delayed, reason: "conflict" }), false);
  strictEqual(await write(first, { ...delayed, attempt: 2 }, "other"), false);
  await rejects(readTurnAnalysis(first, "other"), /lease lost/);
  await recordTurn(first, turn, true);
  deepStrictEqual((await read(first))[0].analysis, { ...delayed, version: 1 });
  await rejects(
    recordTurn(first, { ...turn, text: "conflict" }),
    /Conflicting/
  );
  await rejects(recordTurn(first, { ...turn, revision: 3 }), /revision gap/);
  await rejects(
    recordTurn(first, { ...turn, sessionId: "wrong" }),
    /lease lost/
  );
  await recordTurn(first, {
    ...turn,
    revision: 2,
    speaker: { kind: "team", userId: "u" },
  });
  strictEqual(await prisma.canonicalTurn.count({ where }), 2);
  strictEqual(await drainMeeting({ ...first, orgId: "other" }), false);
  const manifest = { version: 1, finalSamples: [1024, 0] };
  strictEqual(await sealMeeting(first, manifest), false);
  await rejects(
    prisma.meetingRuntime.update({ where, data: { state: "READY" } })
  );
  await prisma.meetingRuntime.update({
    where,
    data: { leaseUntil: new Date(0) },
  });
  strictEqual(await renewMeeting(first), false);
  const second = await claimMeeting(scope, "replacement");
  strictEqual(second.generation, 2);
  strictEqual(await write(first, { state: "complete", attempt: 2 }), false);
  await rejects(read(first), /lease lost/);
  const restored = await read(second);
  strictEqual(restored.length, 1);
  strictEqual(restored[0].analysis.state, "deferred");
  strictEqual(restored[0].analysis.attempt, 1);
  strictEqual(restored[0].text, turn.text);
  strictEqual(
    (await readTurnAnalysis(second, sessionId, turn.turnId)).length,
    0
  );
  sourceRevision = 2;
  const journal = analysisStore(second, sessionId);
  const [{ utterance, checkpoint }] = await journal.load(true);
  deepStrictEqual(checkpoint.retryClaims, retryClaims);
  strictEqual(utterance.utteranceId, "t");
  strictEqual(utterance.timestamp, 1234);
  strictEqual(utterance.duration, 0.032);
  strictEqual(utterance.revision, 2);
  strictEqual(utterance.speaker.userId, undefined);
  strictEqual(utterance.speaker.nameDisputed, true);
  const done = {
    state: "recovered",
    attempt: 2,
    outcome: {
      findings: [
        {
          category: "policy_violation",
          claimIndex: 0,
          id: "a1",
          description: "Test policy risk",
        },
      ],
    },
  };
  const reserved = {
    state: "deferred",
    attempt: 2,
    reason: "recovering",
    retryClaims,
  };
  for (const stale of [
    reserved,
    done,
    { state: "complete", attempt: 3 },
    { state: "filtered", attempt: 3 },
  ]) {
    strictEqual(
      await journal.save(pendingTurn.utterance, { ...stale, version: 1 }),
      false,
      "Old source revision cannot settle or reserve work"
    );
  }
  strictEqual(await write(second, reserved), true);
  strictEqual(await write(second, reserved), true);
  strictEqual(await write(first, done), false);
  strictEqual(await write(second, done, "other"), false);
  strictEqual(await write(second, { ...reserved, reason: "conflict" }), false);
  strictEqual(await write(second, { state: "complete", attempt: 2 }), false);
  strictEqual(await write(second, { ...done, attempt: 1 }), false);
  strictEqual(await journal.save(utterance, { ...done, version: 1 }), true);
  strictEqual(await write(second, reserved), false);
  strictEqual(
    await write(second, {
      state: "unresolved",
      attempt: 2,
      reason: "retry_limit",
    }),
    false
  );
  strictEqual((await journal.load(true)).length, 0);
  deepStrictEqual((await journal.load())[0].checkpoint, {
    ...done,
    version: 1,
  });
  strictEqual(await write(second, done), true);
  strictEqual(await write(second, delayed), false);
  strictEqual(await write(second, { ...delayed, attempt: 3 }), false);
  deepStrictEqual((await read(second))[0].analysis, {
    ...done,
    version: 1,
    sourceRevision,
  });
  await rejects(recordTurn(first, { ...turn, revision: 3 }), /lease lost/);
  await verifyReview(second, sessionId);
  await recordTurn(
    second,
    { ...turn, turnId: "pending-review", text: "Synthetic disclosure" },
    true
  );
  const originalPending = (await journal.load(true)).find(
    (r) => r.utterance.utteranceId === "pending-review"
  ).utterance;
  strictEqual(
    await journal.save(originalPending, {
      version: 1,
      state: "complete",
      attempt: 1,
    }),
    true
  );
  await recordTurn(second, {
    ...turn,
    turnId: "pending-review",
    revision: 2,
    text: "Revised synthetic disclosure",
    channel: 0,
    offsetSamples: 128,
    lengthSamples: 640,
    speaker: { ...turn.speaker, speechTimestamp: 1242 },
  });
  strictEqual(
    await journal.save(originalPending, {
      version: 1,
      state: "complete",
      attempt: 1,
    }),
    false
  );
  const revisedTurn = (await journal.load(true)).find(
    (r) => r.utterance.utteranceId === "pending-review"
  ).utterance;
  deepStrictEqual(
    (await journal.reload("pending-review")).utterance,
    revisedTurn
  );
  strictEqual(await journal.reload("absent-turn"), undefined);
  strictEqual(revisedTurn.text, "Revised synthetic disclosure");
  strictEqual(revisedTurn.timestamp, 1242);
  strictEqual(revisedTurn.channel, 0);
  strictEqual(revisedTurn.startOffset, 0.008);
  strictEqual(revisedTurn.duration, 0.04);
  strictEqual(revisedTurn.speaker.nameDisputed, true);
  await recordTurn(
    second,
    { ...turn, turnId: "claim-review", text: "Synthetic review claim" },
    true
  );
  await recordTurn(
    second,
    { ...turn, turnId: "retry-review", text: "Delayed synthetic disclosure" },
    true
  );
  const recovered = { state: "recovered", attempt: 3 };
  strictEqual(
    await saveTurnAnalysis(second, sessionId, "retry-review", recovered),
    true
  );
  await recordTurn(second, {
    ...turn,
    turnId: "retry-review",
    text: "Delayed synthetic disclosure",
    revision: 2,
    lengthSamples: turn.lengthSamples + 1,
  });
  strictEqual(
    await saveTurnAnalysis(second, sessionId, "retry-review", recovered, 2),
    false
  );
  strictEqual(
    await saveTurnAnalysis(
      second,
      sessionId,
      "retry-review",
      {
        state: "unresolved",
        attempt: 3,
        reason: "retry_limit",
      },
      2
    ),
    true
  );
  // Preserve the reservations seen when shutdown interrupted live inference.
  for (const attempt of [2, 3]) {
    const turnId = `interrupted-${attempt}`;
    await recordTurn(
      second,
      { ...turn, turnId, text: "Interrupted synthetic disclosure" },
      true
    );
    strictEqual(
      await saveTurnAnalysis(second, sessionId, turnId, {
        state: "deferred",
        attempt,
        reason: "recovering",
        retryClaims: [{ category: "information_risk", claimIndex: 0 }],
      }),
      true
    );
  }
  const signal = {
    key: `${sessionId}:undiscussed_agenda:meeting_end`,
    category: "undiscussed_agenda",
    delivered: false,
  };
  const forTurn = { ...utterance, utteranceId: "pending-review" };
  const ack = { ...signal, delivered: true };
  strictEqual(await journal.saveSignal(forTurn, "s1", ack), false);
  strictEqual(
    await analysisStore(first, sessionId).saveSignal(forTurn, "s1", signal),
    false
  );
  strictEqual(
    await journal.saveSignal({ ...forTurn, sessionId: "other" }, "s1", signal),
    false
  );
  strictEqual(await journal.saveSignal(forTurn, "s1", signal), true);
  strictEqual(await journal.saveSignal(forTurn, "s1", signal), true);
  strictEqual(
    await journal.saveSignal(forTurn, "s1", { ...ack, targetUserId: "other" }),
    false
  );
  const overflow = { state: "deferred", attempt: 2, reason: "overflow" };
  const settled = await Promise.all([
    journal.saveSignal(forTurn, "s1", ack),
    journal.saveSignal(forTurn, "s2", {
      ...signal,
      category: "missing_clarity",
      key: `${sessionId}:missing_clarity:topic`,
    }),
    saveTurnAnalysis(second, sessionId, forTurn.utteranceId, overflow, 2),
  ]);
  deepStrictEqual(settled, [true, true, true]);
  strictEqual(
    await saveTurnAnalysis(second, sessionId, forTurn.utteranceId, overflow, 2),
    true
  );
  strictEqual(await journal.saveSignal(forTurn, "s1", ack), true);
  strictEqual(await journal.saveSignal(forTurn, "s1", signal), false);
  console.log(
    "Verified independent speaker receipts, concurrent writes and ownership"
  );
  strictEqual(await drainMeeting(first), false);
  strictEqual(await drainMeeting(second), true);
  const { endedAt, deleteBy } = await runtime();
  strictEqual(deleteBy.getTime() - endedAt.getTime(), 10_800_000);
  strictEqual(await drainMeeting(second), true);
  deepStrictEqual((await runtime()).endedAt, endedAt);
  strictEqual(await sealMeeting(first, manifest), false);
  const audio = {
    kind: "audio",
    objectKey: `${org.id}/${meeting.id}/2/0/0`,
    channel: 0,
    offsetSamples: 0n,
    lengthSamples: 512,
  };
  deepStrictEqual(
    await Promise.all([
      recordSegment(second, audio),
      recordSegment(second, audio),
    ]),
    [true, true]
  );
  strictEqual(
    await recordSegment(second, { ...audio, lengthSamples: 1024 }),
    false
  );
  strictEqual(
    await recordSegment(second, {
      ...audio,
      objectKey: `${audio.objectKey}-changed`,
    }),
    false
  );
  const gap = {
    kind: "gap",
    reason: "disconnected",
    channel: 0,
    offsetSamples: 512n,
    lengthSamples: 512,
  };
  strictEqual(await recordSegment(first, gap), false);
  await rejects(
    recordSegment(second, { ...gap, offsetSamples: 511n }),
    /overlapping/
  );
  await rejects(sealMeeting(second, manifest), /Manifest/);
  strictEqual((await runtime()).state, "DRAINING");
  const pending = await prisma.meetingOutbox.findMany({ where });
  strictEqual(pending.length, 1);
  strictEqual(pending[0].stage, "CLEANUP");
  strictEqual(deleteBy.getTime() - pending[0].availableAt.getTime(), 300_000);
  await prisma.meetingRuntime.update({
    where,
    data: { leaseUntil: new Date(0) },
  });
  const third = await claimMeeting(scope, "recovered");
  strictEqual(await recordingCheckpoint(second), null);
  deepStrictEqual(await recordingCheckpoint(third), {
    state: "DRAINING",
    mic: 512n,
    system: 0n,
  });
  strictEqual(await recordSegment(third, gap), true);
  strictEqual(await recordSegment(third, gap), true);
  strictEqual(await recordSegment(third, { ...gap, reason: "other" }), false);
  await rejects(
    recordSegment(third, { ...gap, offsetSamples: 1536n }),
    /Missing/
  );
  console.log(
    "Verified serialized appends, duplicate receipts and incompatible offsets"
  );
  const results = await Promise.all([
    sealMeeting(third, manifest),
    sealMeeting(third, manifest),
  ]);
  strictEqual(results.filter(Boolean).length, 1);
  strictEqual((await runtime()).state, "SEALED");
  strictEqual(await claimMeeting(scope, "third"), null);
  deepStrictEqual(
    (await prisma.meetingOutbox.findMany({ where }))
      .map((row) => row.stage)
      .sort(),
    ["CLEANUP", "TRANSCRIBE_MIC", "TRANSCRIBE_SYSTEM"]
  );
  await rejects(
    prisma.meeting.delete({ where: { id: meeting.id } }),
    /cleanup is still pending/
  );
  strictEqual(await prisma.meetingStage.count({ where }), 3);
  strictEqual(await renewMeeting(second), false);
  for (const state of [
    "PROCESSING",
    "PARTIAL",
    "PROCESSING",
    "FAILED",
    "PROCESSING",
    "READY",
  ]) {
    const row = await prisma.meetingRuntime.update({ where, data: { state } });
    strictEqual(row.state, state);
    if (
      state === "PROCESSING" &&
      (await prisma.meetingStage.count({ where })) === 3
    ) {
      await verifySealed({
        ...scope,
        clientId: client.id,
        sessionId,
        revision: 1,
      });
    }
  }
  await rejects(
    prisma.meetingRuntime.update({ where, data: { state: "PROCESSING" } })
  );
  ok(
    (await prisma.meeting.findUniqueOrThrow({ where: { id: meeting.id } }))
      .endedAt
  );
  await prisma.meetingStage.updateMany({
    where: { ...where, stage: "CLEANUP" },
    data: { finishedAt: new Date() },
  });
  await prisma.meeting.delete({ where: { id: meeting.id } });
  console.log(
    "Verified 12 competing claims, tenant fencing, failover, close, outbox and processing transitions"
  );
} finally {
  // The disposable stack is removed on exit, including after a failed check.
  await prisma.$disconnect();
}
