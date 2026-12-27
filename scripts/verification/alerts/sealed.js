import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { saveReviewAnalysis } from "@larity/db/meeting-runtime";
import { settleSealedMeeting } from "meeting-mode";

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
  let calls = 0;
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
        analyze: (ctx) => {
          assert(
            ["pending-review", "retry-review"].includes(ctx.triggerUtteranceId)
          );
          calls++;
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
  assert.equal((await verify()).recovered, 2);
  assert.equal((await verify()).recovered, 0);
  assert.equal(calls, 2);
  const retried = await prisma.canonicalTurn.findFirstOrThrow({
    where: { meetingId, turnId: "retry-review" },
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
