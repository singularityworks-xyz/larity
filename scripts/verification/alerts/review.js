import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { recordTurn, saveTurnAnalysis } from "@larity/db/meeting-runtime";
import { MeetingInsightsService } from "../../../apps/control/src/features/meetings/review/meeting-insights.service";

export async function verifyReview(lease, sessionId) {
  const { orgId, meetingId } = lease;
  const [owner, peer, outsider, foreign] = Array.from({ length: 4 }, () =>
    crypto.randomUUID()
  );
  const other = await prisma.org.create({
    data: { name: "Other", slug: crypto.randomUUID() },
  });
  await prisma.user.createMany({
    data: [owner, peer, outsider, foreign].map((id) => ({
      id,
      email: `${id}@example.invalid`,
      orgId: id === foreign ? other.id : orgId,
      name: "Reviewer",
    })),
  });
  await prisma.meetingParticipant.createMany({
    data: [owner, peer, foreign].map((userId) => ({ meetingId, userId })),
  });
  const turnId = "review-example";
  await recordTurn(
    lease,
    {
      sessionId,
      turnId,
      revision: 1,
      text: "Synthetic test",
      channel: 0,
      offsetSamples: 512,
      lengthSamples: 512,
      speaker: {
        userId: owner,
        type: "TEAM",
        confidence: 1,
        speakerId: "ada",
        name: "Owner",
        diarizationIndices: [0],
        speechTimestamp: 2345,
        isCurrentUser: true,
      },
    },
    true
  );
  assert(
    await saveTurnAnalysis(lease, sessionId, turnId, {
      attempt: 2,
      state: "recovered",
      outcome: {
        findings: [
          {
            id: "p",
            targetUserId: owner,
            category: "risky_commitment",
            claimIndex: 0,
            description: "Private reminder",
          },
          {
            id: "s",
            category: "policy_violation",
            claimIndex: 1,
            description: "Shared reminder",
          },
        ],
      },
    })
  );
  const read = (id) => MeetingInsightsService.getInsights(meetingId, id);
  assert.equal(await read(foreign), null);
  assert.equal(await read(outsider), null);
  const own = await read(owner);
  const theirs = await read(peer);
  assert.deepEqual(
    own.recovery.findings.map((f) => f.id),
    ["a1", "p", "s"]
  );
  assert.deepEqual(
    theirs.recovery.findings.map((f) => f.id),
    ["a1", "s"]
  );
  assert(!JSON.stringify(theirs).includes("Private reminder"));
  assert.equal(own.analysis, null);
  assert.deepEqual(own.importantPoints, []);
  const revise = async (revision, userId) =>
    recordTurn(lease, {
      sessionId,
      turnId,
      revision,
      text: "Synthetic test",
      channel: 0,
      offsetSamples: 512,
      lengthSamples: 512,
      speaker: {
        userId,
        type: "TEAM",
        confidence: 1,
        speakerId: "ada",
        name: "Member",
        diarizationIndices: [0],
        speechTimestamp: 2345,
        isCurrentUser: true,
      },
    });
  await revise(2, owner);
  assert((await read(owner)).recovery.findings.some((f) => f.id === "p"));
  await revise(3, peer);
  for (const id of [owner, peer]) {
    const updated = await read(id);
    assert.deepEqual(
      updated.recovery.findings.map((f) => f.id),
      ["a1", "s"]
    );
    assert(!JSON.stringify(updated).includes("Private reminder"));
  }
  await revise(4, owner);
  assert(!JSON.stringify(await read(owner)).includes("Private reminder"));
  await prisma.meetingParticipant.deleteMany({
    where: { meetingId, userId: owner },
  });
  assert.equal(await read(owner), null);
  console.log(
    "Verified viewer-specific recovery, revoked membership and organization boundaries"
  );
}
