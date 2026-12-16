import { expect, mock, test } from "bun:test";
import { check } from "../check.js";

const root = process.cwd();
const meetingId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const hostId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const attendeeId = "cccccccc-cccc-4ccc-accc-cccccccccccc";
const get = (userId) =>
  new Request(`http://localhost/meetings/${meetingId}/brief`, {
    headers: { "x-fixture-user": userId },
  });
const providerModelCalls = [];
const tasks = [];
let savedBrief = null;
let activeDecisionReads = 0;
const fakeDb = {
  meeting: {
    findUnique: async ({ select }) =>
      select
        ? { preMeetingBrief: savedBrief }
        : {
            id: meetingId,
            clientId: "client",
            client: { name: "Client" },
            participants: [
              { role: "HOST", userId: hostId },
              { role: "ATTENDEE", userId: attendeeId },
            ],
          },
    findMany: async () => [],
    update: ({ data }) => {
      savedBrief = data.preMeetingBrief;
    },
  },
  decision: {
    findMany: () => {
      activeDecisionReads++;
      return [{ title: "Existing signed contract", status: "ACTIVE" }];
    },
  },
  task: { findMany: async () => tasks },
  openQuestion: { findMany: async () => [] },
  importantPoint: { findMany: async () => [] },
};
const fixtureRedis = { set: async () => "OK", eval: async () => 1 };
const geminiModule = `${root}/node_modules/@google/genai/dist/node/index.mjs`;
mock.module(`${root}/packages/db/src/client.ts`, () => ({ prisma: fakeDb }));
mock.module(`${root}/packages/db/redis/index.ts`, () => ({
  getRedisClient: () => fixtureRedis,
}));
mock.module(geminiModule, () => ({
  GoogleGenAI: class {
    models = {
      generateContent: ({ contents }) => {
        providerModelCalls.push(contents);
        return {
          text: JSON.stringify({
            tldr: "existing account",
            sentiment: "Neutral",
            suggestedAgenda: [],
            landmines: [],
          }),
        };
      },
    };
  },
  Type: { OBJECT: "OBJECT", STRING: "STRING", ARRAY: "ARRAY" },
}));
const briefPath = `${root}/packages/meeting-mode/src/briefs/ai-brief-generator.ts`;
const { AIBriefGeneratorService } = await import(briefPath);
const Elysia = (await import(`${root}/node_modules/elysia/dist/index.mjs`))
  .Elysia;
mock.module(`${root}/packages/meeting-mode/src/index.ts`, () => ({
  AIBriefGeneratorService,
}));
mock.module(`${root}/apps/control/src/middleware/auth.ts`, () => ({
  requireAuth: new Elysia().derive({ as: "global" }, ({ request }) => ({
    user: { id: request.headers.get("x-fixture-user") },
  })),
}));
mock.module(
  `${root}/apps/control/src/features/meetings/meeting.service.ts`,
  () => ({
    MeetingService: {},
    ForbiddenError: class extends Error {},
    NotFoundError: class extends Error {},
  })
);
const { meetingsRoutes } = await import(
  `${root}/apps/control/src/features/meetings/meetings.routes.ts`
);
test("decision-only history uses no-context fallback", async () => {
  const result = await AIBriefGeneratorService.generateBriefData(
    meetingId,
    hostId
  );
  console.log(
    "actual decision-only brief",
    JSON.stringify({
      tldr: result.tldr,
      activeDecisionReads,
      providerCalls: providerModelCalls.length,
    })
  );
  check(
    "history",
    [result.tldr.includes("first meeting"), activeDecisionReads > 0],
    [true, false],
    [false, true]
  );
  console.log(
    "expected: brief considers the active contract decision and does not misreport first meeting"
  );
});
test("second authorized attendee receives first caller's saved mine/theirs classification", async () => {
  tasks.push(
    {
      id: "h-task",
      title: "Host send quote",
      status: "OPEN",
      assigneeId: hostId,
    },
    {
      id: "a-task",
      title: "Attendee schedule review",
      status: "OPEN",
      assigneeId: attendeeId,
    }
  );
  const hostResponse = await meetingsRoutes.handle(get(hostId));
  const attendeeResponse = await meetingsRoutes.handle(get(attendeeId));
  const host = await hostResponse.json();
  const attendee = await attendeeResponse.json();
  console.log(
    "actual personalized brief",
    JSON.stringify({
      hostStatus: hostResponse.status,
      attendeeStatus: attendeeResponse.status,
      host: host?.data?.commitments,
      attendee: attendee?.data?.commitments,
      providerCalls: providerModelCalls.length,
    })
  );
  expect(host?.data?.commitments.mine[0]?.id).toBe("h-task");
  check("owner", attendee?.data?.commitments.mine[0]?.id, "h-task", "a-task");
  console.log("expected attendee mine: a-task, attendee theirs: h-task");
});
