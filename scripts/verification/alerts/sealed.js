import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import {
  readReviewAnalysis,
  saveReviewAnalysis,
} from "@larity/db/meeting-runtime";
import { settleSealedMeeting } from "meeting-mode";

async function verifyReviewClaim(scope) {
  const marker = {
    state: "unresolved",
    reason: "sealed_interrupted",
    attempt: 2,
  };
  const done = { state: "recovered", attempt: 2 };
  const save = (checkpoint, token, patch = {}, expected = 0) =>
    saveReviewAnalysis(
      { ...scope, ...patch },
      "claim-review",
      expected,
      checkpoint,
      token
    );
  const tokens = [crypto.randomUUID(), crypto.randomUUID()];
  assert.equal(await save(done, tokens[0]), false);
  const owners = await Promise.all(tokens.map((token) => save(marker, token)));
  assert.equal(owners.filter(Boolean).length, 1);
  const winner = tokens[owners.indexOf(true)];
  const loser = tokens[owners.indexOf(false)];
  assert.equal(await save(marker, winner), true);
  assert.equal(await save(marker, loser), false);
  assert.equal(await save(done, loser), false);
  assert.equal(await save(done, winner, { sessionId: "other" }), false);
  assert.equal(
    await save(done, winner, { revision: scope.revision + 1 }),
    false
  );
  assert.equal(await save(done, winner, {}, 1), false);
  assert.equal(await save(done, winner), true);
  assert.equal(await save(marker, winner), false);
  assert.equal(await save({ ...done, state: "unresolved" }, winner), false);
  const row = await prisma.canonicalTurn.findFirstOrThrow({
    where: { meetingId: scope.meetingId, turnId: "claim-review" },
  });
  assert.deepEqual(row.analysis, { ...done, version: 1 });
}

export async function verifySealed(scope) {
  const { meetingId, revision } = scope;
  const save = (patch = {}) =>
    saveReviewAnalysis({ ...scope, ...patch }, "pending-review", 0, {
      state: "recovered",
      attempt: 2,
    });
  assert.equal(await save(), false);
  await prisma.meetingStage.create({
    data: { meetingId, revision, stage: "SUMMARY" },
  });
  assert.equal(await save({ revision: 2 }), false);
  assert.equal(await save({ orgId: "foreign" }), false);
  assert.equal(await save({ clientId: "other" }), false);
  assert.equal(await save({ sessionId: "wrong" }), false);
  const page = await readReviewAnalysis(scope);
  const revised = page.find((r) => r.turnId === "review-example");
  assert.equal(revised.sourceRevision, 4);
  assert.equal(revised.sourceRevoked, true);
  for (const patch of [
    { orgId: "other" },
    { clientId: "other" },
    { sessionId: "other" },
    { revision: revision + 1 },
  ]) {
    assert.deepEqual(await readReviewAnalysis({ ...scope, ...patch }), []);
  }
  await verifyReviewClaim(scope);
  let calls = 0;
  let resumeAt = 0;
  let checks = 0;
  const verify = () =>
    settleSealedMeeting(scope, {
      payload: {
        ...scope,
        version: 1,
        loadedAt: 0,
        openDecisions: [],
        knownConstraints: [],
        activePolicyGuardrails: [],
        keywordBlocklists: [],
        clientNameList: [],
        calendarAgendaItems: [],
        priorCommitments: [],
      },
      analyzer: {
        grouped: true,
        cooldownMs: (id) => {
          assert.equal(id, scope.sessionId);
          checks++;
          return Math.max(0, resumeAt - performance.now());
        },
        analyze: async (ctx) => {
          assert(performance.now() >= resumeAt, "Provider pause ignored");
          if (ctx.triggerUtteranceId.startsWith("interrupted-")) {
            assert.deepEqual(ctx.retryClaims, [0]);
            const saved = await prisma.canonicalTurn.findFirstOrThrow({
              where: { meetingId, turnId: ctx.triggerUtteranceId, revision: 1 },
            });
            assert.equal(saved.analysis.reason, "sealed_interrupted");
            assert.deepEqual(saved.analysis.retryClaims, [
              { category: "information_risk", claimIndex: 0 },
            ]);
          }
          assert(
            [
              "pending-review",
              "retry-review",
              "interrupted-2",
              "interrupted-3",
            ].includes(ctx.triggerUtteranceId)
          );
          if (ctx.triggerUtteranceId === "pending-review") {
            assert.equal(ctx.utterance, "Revised synthetic disclosure");
            assert.equal(ctx.speaker.nameDisputed, true);
          }
          calls++;
          if (calls === 1) {
            resumeAt = performance.now() + 150;
          }
          return Promise.resolve({
            response: null,
            responses: [
              {
                alertType: "information_risk",
                claimIndex: 0,
                evidenceId: "current",
                confidence: 1,
                severity: "critical",
                shouldSurface: true,
                routing: "shared",
                message: "Disclosure",
                suggestion: "Check authorization before sharing.",
                surfaceReason: "Check this statement.",
              },
            ],
            promptTokens: 140,
            completionTokens: 20,
          });
        },
      },
    });
  const before = await prisma.meetingRuntime.findUniqueOrThrow({
    where: { meetingId },
  });
  const result = await verify();
  assert.equal(result.recovered, 4);
  assert.equal(result.unresolved, 1);
  assert.equal((await verify()).recovered, 0);
  assert.equal(calls, 4);
  assert(checks >= 4);
  for (const attempt of [2, 3]) {
    const row = await prisma.canonicalTurn.findFirstOrThrow({
      where: { meetingId, turnId: `interrupted-${attempt}` },
    });
    assert.equal(row.analysis.state, "recovered");
    assert.equal(row.analysis.attempt, attempt + 1);
    assert.equal(row.analysis.outcome.findings.length, 1);
    assert.equal(row.analysis.outcome.findings[0].category, "information_risk");
    assert.equal(row.analysis.outcome.delivered?.length ?? 0, 0);
  }
  const retried = await prisma.canonicalTurn.findFirstOrThrow({
    where: { meetingId, turnId: "retry-review", revision: 1 },
  });
  assert.equal(retried.analysis.attempt, 4);
  assert.equal(retried.analysis.state, "recovered");
  const after = await prisma.meetingRuntime.findUniqueOrThrow({
    where: { meetingId },
  });
  assert.deepEqual(after.manifest, before.manifest);
  assert.equal(await save(), false);
  const row = await prisma.canonicalTurn.findFirstOrThrow({
    where: { meetingId, turnId: "pending-review" },
  });
  assert.equal(row.analysis.signals.s1.delivered, true);
  assert.equal(row.analysis.signals.s2.delivered, false);
  assert.equal(row.analysis.outcome.findings[0].category, "information_risk");
  await prisma.meetingStage.updateMany({
    where: { meetingId, revision, stage: "SUMMARY" },
    data: { finishedAt: new Date() },
  });
  assert.equal((await verify()).recovered, 0);
  console.log(
    "Verified sealed analysis ownership, retries and immutable manifest"
  );
}
