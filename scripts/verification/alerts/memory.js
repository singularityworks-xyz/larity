import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { Tier3SearchEngine } from "../../../packages/meeting-mode/src/analysis/tiers/tier3/tier3";

// Run only on the self-contained database initialized by domain.js.
export async function verifyHistoryProbe(client) {
  const payload = {
    clientId: client.id,
    orgId: client.orgId,
    knownConstraints: [],
    priorCommitments: [],
    openDecisions: [],
    activePolicyGuardrails: [],
  };
  const engine = new Tier3SearchEngine();
  const empty = () => engine.canSkipMemory(payload);
  const other = await prisma.client.create({
    data: { orgId: client.orgId, name: "Peer", slug: "history-peer" },
  });
  const decision = await prisma.decision.create({
    data: {
      clientId: other.id,
      title: "Terms",
      content: "External",
      tags: [],
      createdAt: new Date(0),
    },
  });
  const vector = JSON.stringify([1, ...new Array(767).fill(0)]);
  await prisma.$executeRaw`UPDATE decisions SET embedding=${vector}::vector WHERE id=${decision.id}`;
  assert.equal(await empty(), true);
  await prisma.decision.update({
    where: { id: decision.id },
    data: { clientId: client.id },
  });
  assert.equal(await empty(), false);
  await prisma.decision.update({
    where: { id: decision.id },
    data: { status: "SUPERSEDED" },
  });
  assert.equal(await empty(), true);
  const point = await prisma.importantPoint.create({
    data: {
      clientId: client.id,
      content: "Earlier deadline",
      category: "INSIGHT",
    },
  });
  await prisma.$executeRaw`UPDATE important_points SET embedding=${vector}::vector WHERE id=${point.id}`;
  assert.equal(await empty(), false);
  console.log(
    "Verified vector search bypass with client boundaries, old decisions and notes outside the preload"
  );
}
