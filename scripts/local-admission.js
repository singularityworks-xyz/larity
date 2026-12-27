import assert from "node:assert/strict";
import { prisma } from "@larity/db";

const url = new URL(process.env.DATABASE_URL);
assert(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
assert.equal(process.env.NODE_ENV, "development");
assert.equal(process.env.LARITY_RELEASE, "local");
await prisma.meetingAdmission.upsert({
  where: { id: 1 },
  create: { id: 1, release: "local", capacity: 5, evidence: "local" },
  update: {},
});
await prisma.$disconnect();
