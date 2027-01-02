import { expect, test } from "bun:test";
import { createPolicyGuardrailSchema } from "../features/clients/guardrails/policy-guardrail.validator";
import { userIdSchema } from "../features/identity/users/user.validator";
import { createImportantPointSchema } from "../features/meeting-records/important-points/important-point.validator";
import { createOpenQuestionSchema } from "../features/meeting-records/open-questions/open-question.validator";
import { createTaskSchema } from "../features/meeting-records/tasks/task.validator";
import { meetingExtractionSchema } from "../features/meetings/meeting.validator";
import { createMeetingParticipantSchema } from "../features/meetings/sessions/meeting-participant.validator";

const meetingId = crypto.randomUUID();
const clientId = crypto.randomUUID();
const account = "Az7E".repeat(8);
function accepted(id: string) {
  const point = { clientId, content: "Evidence", speakerId: id };
  const task = { clientId, title: "Follow up", assigneeId: id, creatorId: id };
  const question = { clientId, question: "Does it ship?", assigneeId: id };
  return [
    userIdSchema.safeParse({ id }),
    createMeetingParticipantSchema.safeParse({ meetingId, userId: id }),
    createImportantPointSchema.safeParse(point),
    createTaskSchema.safeParse(task),
    createOpenQuestionSchema.safeParse(question),
    createPolicyGuardrailSchema.safeParse({
      orgId: clientId,
      createdById: id,
      ruleType: "CUSTOM",
      name: "Rule",
      description: "Example",
    }),
    meetingExtractionSchema.safeParse({
      tasks: [task],
      openQuestions: [question],
      importantPoints: [point],
    }),
  ].map((r) => r.success);
}
test("meeting participants, speakers and task owners accept both stored account formats", () => {
  for (const id of [account, crypto.randomUUID()]) {
    expect(accepted(id)).toEqual(new Array(7).fill(true));
  }
});
test("only account references accept auth IDs, and malformed values are rejected", () => {
  for (const id of [
    "",
    "a".repeat(31),
    "a".repeat(33),
    "!".repeat(32),
    "bad user",
  ]) {
    expect(accepted(id)).toEqual(new Array(7).fill(false));
  }
  expect(
    createMeetingParticipantSchema.safeParse({
      meetingId: account,
      userId: account,
    }).success
  ).toBe(false);
  expect(
    createImportantPointSchema.safeParse({
      clientId: account,
      speakerId: account,
      content: "x",
    }).success
  ).toBe(false);
});
