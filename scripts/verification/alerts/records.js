import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { HomeService } from "../../../apps/control/src/features/home/home.service";
import { DecisionService } from "../../../apps/control/src/features/meeting-records/decisions/decision.service";
import { ImportantPointService } from "../../../apps/control/src/features/meeting-records/important-points/important-point.service";
import { OpenQuestionService } from "../../../apps/control/src/features/meeting-records/open-questions/open-question.service";
import { recordAccess } from "../../../apps/control/src/features/meeting-records/record-access";
import { TaskService } from "../../../apps/control/src/features/meeting-records/tasks/task.service";
import { MeetingInsightsService } from "../../../apps/control/src/features/meetings/review/meeting-insights.service";

export async function verifyRecords(meetingId, host, peer, admin, outsider) {
  const { clientId } = await prisma.meeting.findUniqueOrThrow({
    where: { id: meetingId },
    select: { clientId: true },
  });
  const access = recordAccess(host.id);
  const scope = { clientId, meetingId };
  const title = "Meeting evidence";
  const decision = await DecisionService.create(access, {
    ...scope,
    title,
    content: title,
    tags: [],
  });
  const task = await TaskService.create(access, {
    ...scope,
    title,
    creatorId: host.id,
    assigneeId: peer,
  });
  const question = await OpenQuestionService.create(access, {
    ...scope,
    question: title,
    assigneeId: peer,
  });
  const point = await ImportantPointService.create(access, {
    ...scope,
    content: title,
    category: "COMMITMENT",
    speakerId: peer,
    transcriptEvidence: "Confidential evidence",
  });
  await TaskService.update(access, task.id, { decisionId: decision.id });
  const services = [
    [DecisionService, decision],
    [TaskService, task],
    [OpenQuestionService, question],
    [ImportantPointService, point],
  ];
  const assertRecords = async (userId, visible) => {
    const viewer = recordAccess(userId);
    for (const [service, row] of services) {
      const result = await service.findById(viewer, row.id);
      if (visible) {
        assert.equal(result?.id, row.id);
      } else {
        assert.equal(result, null);
      }
    }
  };
  await assertRecords(peer, true);
  await assertRecords(admin, false);
  await assertRecords(outsider, false);
  const insights = await MeetingInsightsService.getInsights(meetingId, peer);
  assert.equal(insights.tasks[0].decisionId, decision.id);
  assert.equal(
    insights.importantPoints[0].transcriptEvidence,
    point.transcriptEvidence
  );
  const home = () => HomeService.getHome(peer, host.orgId);
  assert.equal((await home()).openCommitments[0].id, point.id);
  return async () => {
    await assertRecords(peer, false);
    assert.equal((await home()).openCommitments.length, 0);
    assert.equal(
      (await TaskService.findAll(recordAccess(peer), { clientId })).length,
      0
    );
    console.log(
      "Verified saved meeting, decision links, speaker evidence and home commitments follow current membership"
    );
  };
}
