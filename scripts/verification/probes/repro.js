import { check } from "../check.js";

const { CostManager } = await import(
  `${process.cwd()}/packages/meeting-mode/src/cost/manager`
);
let stored = 0;
let fail = true;
const redis = {
  status: "ready",
  get: async () => String(stored),
  eval: (_script, _count, _key, _owner, cost) => {
    if (fail) {
      throw new Error("unavailable");
    }
    stored = Math.max(stored, Number(cost));
    return String(stored);
  },
};
const m = new CostManager(redis, {});
await m.recordCost("session", 1e6, 0, "gemini-3.1-flash-lite");
console.log("outage local cost", await m.getSessionCost("session"));
fail = false;
await m.recordCost("session", 1e6, 0, "gemini-3.1-flash-lite");
console.log(
  "recovered actual",
  await m.getSessionCost("session"),
  "expected",
  0.5,
  "redis",
  stored
);
check(
  "usage",
  await new CostManager(redis).getSessionCost("session"),
  0.5,
  0.5
);
