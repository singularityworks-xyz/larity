import { check } from "../check.js";

const src = `${process.cwd()}/packages/meeting-mode/src/`;
const { ConstraintManager } = await import(`${src}constraint/manager`);
const { assembleTier4Context } = await import(
  `${src}analysis/tiers/tier4/tier4-context`
);
const { sessionChannels, sessionPatterns } = await import(
  `${process.cwd()}/apps/realtime/src/events/redis/subscriber`
);
const sid = "fixture";
const payload = {
  sessionId: sid,
  activePolicyGuardrails: [
    ...Array.from({ length: 26 }, (_, i) => ({
      id: `warn${i}`,
      name: `A${i}`,
      description: "Guidance",
      severity: "WARN",
    })),
    {
      id: "limit",
      name: "Approval",
      description: "Discounts above 10% require approval.",
      severity: "BLOCK",
    },
  ],
  openDecisions: [],
  priorCommitments: [],
  knownConstraints: Array.from({ length: 24 }, (_, i) => ({
    id: `z${i}`,
    content: `Zoom room number ${i + 1}`,
  })),
};
let inflight = 0,
  peak = 0;
const channels = [];
const mgr = new ConstraintManager({
  get: async () => null,
  set: () => Promise.resolve(),
  publish: async (ch) => {
    channels.push(ch);
    inflight++;
    peak = Math.max(peak, inflight);
    await Promise.resolve();
    inflight--;
    return 0;
  },
});
await mgr.ensureHydrated(sid, payload);
const constraints = mgr.getAll(sid);
const ctx = assembleTier4Context({
  utterance: { sessionId: sid, text: "I can grant a 25% discount." },
  allCommitments: [],
  allConstraints: constraints,
  recentUtterances: [],
  tier3: { ledgerMatches: [], memoryMatches: [] },
  payload,
});
console.log({
  count: constraints.length,
  publishes: channels.length,
  maxConcurrent: peak,
  channel: channels[0],
  subscribed: sessionChannels(sid).includes(channels[0]),
  patterns: sessionPatterns(sid),
  first: constraints[0].value,
  sent: ctx.relevantConstraints.length,
  includedPolicy: ctx.relevantConstraints.some((c) =>
    c.value.includes("require approval")
  ),
  rooms: ctx.relevantConstraints.filter((c) => c.value.includes("Zoom")).length,
});
await mgr.closeAll();
check(
  "policy",
  ctx.relevantConstraints.some((c) => c.value.includes("require approval")),
  true,
  true
);
