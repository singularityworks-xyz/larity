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
let duringGeneration;
const tasks = [];
const points = [];
const decisions = [{ title: "Existing signed contract", status: "ACTIVE" }];
let savedBrief = null;
let activeDecisionReads = 0;
const fakeDb = {
  $transaction: (callback) => callback(fakeDb),
  meeting: {
    findUnique: async () => ({
      id: meetingId,
      clientId: "client",
      client: { name: "Client", orgId: "org" },
      preMeetingBrief: savedBrief,
      participants: [
        { role: "HOST", userId: hostId, user: { orgId: "org" } },
        { role: "PARTICIPANT", userId: attendeeId, user: { orgId: "org" } },
        {
          role: "PARTICIPANT",
          userId: "dddddddd-dddd-4ddd-addd-dddddddddddd",
          user: { orgId: "other" },
        },
      ],
    }),
    findMany: async () => [],
    update: ({ data }) => {
      savedBrief = data.preMeetingBrief;
    },
  },
  decision: {
    findMany: () => {
      activeDecisionReads++;
      return decisions;
    },
  },
  task: { findMany: async () => tasks },
  openQuestion: { findMany: async () => [] },
  importantPoint: { findMany: async () => points },
};
const fixtureRedis = { set: async () => "OK", eval: async () => 1 };
const geminiModule = `${root}/node_modules/@google/genai/dist/node/index.mjs`;
mock.module(`${root}/packages/db/src/client.ts`, () => ({ prisma: fakeDb }));
mock.module(`${root}/packages/db/redis/index.ts`, () => ({
  redis: fixtureRedis,
  getRedisClient: () => fixtureRedis,
}));
mock.module(geminiModule, () => ({
  GoogleGenAI: class {
    models = {
      generateContent: ({ contents }) => {
        providerModelCalls.push(contents);
        duringGeneration?.();
        duringGeneration = undefined;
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
const { AIBriefGeneratorService, BriefForbiddenError, BriefNotFoundError } =
  await import(briefPath);
const Elysia = (await import(`${root}/node_modules/elysia/dist/index.mjs`))
  .Elysia;
const { reviewFindings } = await import(
  `${root}/packages/meeting-mode/src/analysis/live/review.ts`
);
mock.module(`${root}/packages/meeting-mode/src/index.ts`, () => ({
  reviewFindings,
  AIBriefGeneratorService,
  BriefForbiddenError,
  BriefNotFoundError,
}));
mock.module(`${root}/apps/control/src/middleware/auth.ts`, () => ({
  isOwnerOrAdmin: () => false,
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
test("decision-only history is included", async () => {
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
    [false, true],
    [false, true]
  );
  console.log(
    "expected: brief considers the active contract decision and does not misreport first meeting"
  );
});
test("each authorized attendee receives their own task classification", async () => {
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
  check("owner", attendee?.data?.commitments.mine[0]?.id, "a-task", "a-task");
  expect(attendee?.data?.commitments.theirs[0]?.id).toBe("h-task");
  expect(savedBrief).not.toHaveProperty("commitments");
  expect(savedBrief.prose).not.toHaveProperty("commitments");
  console.log("expected attendee mine: a-task, attendee theirs: h-task");
});

test("unauthorized viewers cannot read cached prose or tasks", async () => {
  const outsider = await meetingsRoutes.handle(
    get("eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee")
  );
  expect(outsider.status).toBe(403);
  const wrongOrg = await meetingsRoutes.handle(
    get("dddddddd-dddd-4ddd-addd-dddddddddddd")
  );
  expect(wrongOrg.status).toBe(403);
  expect((await outsider.json()).data).toBeUndefined();
});

test("changed memory invalidates shared prose and task projection", async () => {
  const before = providerModelCalls.length;
  tasks.push({
    id: "new-task",
    title: "New commitment",
    status: "OPEN",
    assigneeId: attendeeId,
  });
  const response = await meetingsRoutes.handle(get(attendeeId));
  const result = await response.json();
  expect(response.status).toBe(200);
  expect(result.data.commitments.mine.map((t) => t.id)).toContain("new-task");
  expect(providerModelCalls.length).toBe(before + 1);
  expect(providerModelCalls.at(-1)).toContain("New commitment");
});

test("current decisions and commitments invalidate cache while superseded commitments stay out", async () => {
  const before = providerModelCalls.length;
  decisions.push({
    id: "new-decision",
    title: "Current payment terms",
    status: "ACTIVE",
  });
  points.push(
    {
      id: "p1",
      category: "COMMITMENT",
      content: "Current commitment",
      commitmentStatus: null,
    },
    {
      id: "p2",
      category: "COMMITMENT",
      content: "Replaced promise",
      commitmentStatus: "SUPERSEDED",
    },
    {
      id: "p3",
      category: "COMMITMENT",
      content: "Contradicted promise",
      commitmentStatus: "contradicted",
    }
  );
  const response = await meetingsRoutes.handle(get(hostId));
  expect(response.status).toBe(200);
  expect(providerModelCalls.length).toBe(before + 1);
  expect(providerModelCalls.at(-1)).toContain("Current payment terms");
  expect(providerModelCalls.at(-1)).toContain("Current commitment");
  expect(providerModelCalls.at(-1)).not.toContain("Replaced promise");
  expect(providerModelCalls.at(-1)).not.toContain("Contradicted promise");
});

test("does not save or serve prose when memory changes during generation", async () => {
  const previous = savedBrief;
  tasks.push({
    id: "cause-regeneration",
    title: "Trigger",
    status: "OPEN",
    assigneeId: hostId,
  });
  duringGeneration = () =>
    tasks.push({
      id: "during",
      title: "Changed during generation",
      status: "OPEN",
      assigneeId: hostId,
    });
  const response = await meetingsRoutes.handle(get(hostId));
  expect(response.status).toBe(202);
  expect(savedBrief).toBe(previous);
  const retry = await meetingsRoutes.handle(get(hostId));
  expect(retry.status).toBe(200);
  expect((await retry.json()).data.commitments.mine.map((t) => t.id)).toContain(
    "during"
  );
});
