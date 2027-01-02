import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { Prisma } from "../prisma/generated/prisma/client";

const statements: string[] = [];
let eligible = false;
let role = "PARTICIPANT";
const tx = {
  meetingAdmission: { findUnique: () => ({ release: "fixture", capacity: 4 }) },
  meetingRuntime: { count: () => 0 },
  $executeRaw: (parts: TemplateStringsArray, ...params: unknown[]) => {
    statements.push(Prisma.sql(parts, ...params).text);
    return 1;
  },
  $queryRaw: (parts: TemplateStringsArray, ...params: unknown[]) => {
    const q = Prisma.sql(parts, ...params);
    statements.push(q.text);
    if (q.text.includes("meeting_participants")) {
      expect(q.text).toContain("FOR UPDATE OF p");
      expect(q.text).toContain("FOR SHARE OF m");
      expect(q.text).toContain('u."orgId"=c."orgId"');
      expect(q.text).toContain("p.role='HOST'");
      expect(q.values).toContain("host");
      expect(q.values).toContain("meeting");
      if (!eligible) {
        return [];
      }
      if (!q.text.includes("DRAINING")) {
        return [{ id: "seat", orgId: "org" }];
      }
    }
    return [{ generation: 1, revision: 1, deleteBy: new Date() }];
  },
  meetingParticipant: {
    upsert: () => {
      role = "HOST";
    },
    update: ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      expect(where.id).toBe("seat");
      expect(data).toEqual({ attendedAt: expect.any(Date) });
    },
  },
  meeting: { update: () => true },
  meetingStage: { upsert: () => true },
};
const release = process.env.LARITY_RELEASE;
process.env.LARITY_RELEASE = "fixture";
mock.module("./client", () => ({
  prisma: {
    $transaction: (run: (db: typeof tx) => Promise<unknown>) => run(tx),
  },
}));
// Session route tests replace the public module. Exercise the actual reservation code.
const target = "./meeting-runtime.ts?host-seat";
const { reserveMeeting, requestDrain }: typeof import("./meeting-runtime") =
  await import(target);
beforeEach(() => {
  eligible = false;
  role = "PARTICIPANT";
  statements.length = 0;
});
afterAll(() => {
  mock.restore();
  if (release === undefined) {
    delete process.env.LARITY_RELEASE;
  } else {
    process.env.LARITY_RELEASE = release;
  }
});
const scope = { meetingId: "meeting", orgId: "org" };
test("a missing or demoted host cannot be recreated during reservation", async () => {
  expect(await reserveMeeting(scope, "host", "s")).toBeNull();
  expect(role).toBe("PARTICIPANT");
  expect(
    statements.some((s) => s.includes("INSERT INTO meeting_runtimes"))
  ).toBe(false);
});
test("a current host is locked before runtime insertion and only attendance can change", async () => {
  eligible = true;
  role = "HOST";
  expect(
    await reserveMeeting({ ...scope, orgId: "wrong" }, "host", "s")
  ).toBeNull();
  expect(await reserveMeeting(scope, "host", "s")).toMatchObject({
    owner: "awaiting-host",
    generation: 1,
  });
  const locked = statements.findIndex((s) =>
    s.includes("meeting_participants")
  );
  expect(locked).toBeGreaterThanOrEqual(0);
  expect(locked).toBeLessThan(
    statements.findIndex((s) => s.includes("INSERT INTO meeting_runtimes"))
  );
});
test("the end operation verifies the current host in the same database transition", async () => {
  expect(await requestDrain("meeting", "s", "host")).toBe(false);
  eligible = true;
  expect(await requestDrain("meeting", "s", "host")).toBe(true);
});
