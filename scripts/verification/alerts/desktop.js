import assert from "node:assert/strict";
import { openRenderer } from "./browser.js";

const sessionId = "meeting";
const viewer = (userId) => ({
  sessionId,
  userId,
  width: userId === "ada" ? 320 : 376,
  height: userId === "ada" ? 360 : 480,
  dark: userId === "ada",
});
const browser = await openRenderer([viewer("ada"), viewer("ben")], {
  verbose: process.argv.includes("--verbose"),
});
const common = {
  type: "alert",
  sessionId,
  grouped: true,
  timestamp: Date.now(),
  speaker: { userId: "ada", type: "TEAM", confidence: 1 },
};
const date = {
  ...common,
  id: "promise",
  severity: "high",
  category: "self_contradiction",
  routing: "personal",
  targetUserId: "ada",
  surfaceReason: "The museum delivery date changed from May 1 to May 10.",
  suggestion: "Clarify which date is current.",
};
const discount = {
  ...common,
  id: "discount",
  severity: "critical",
  category: "policy_violation",
  routing: "shared",
  surfaceReason: "The hotel discount is 18%. Discounts over 10% need approval.",
  suggestion: "Ask finance before confirming.",
  guardrail: {
    id: "discount-approval",
    name: "Discount approval",
    clientId: null,
    scope: "organization",
    ruleType: "CUSTOM",
    severity: "BLOCK",
  },
};
const both = (event) => {
  for (const who of ["ada", "ben"]) {
    browser.event(who, event);
  }
};
try {
  const start = Date.now();
  both(date);
  both(discount);
  both(discount);
  const [a, b] = await browser.snapshot();
  if (process.argv.includes("--verbose")) {
    console.log(JSON.stringify({ a, b }));
  }
  assert(a.styled && b.styled, "Missing desktop stylesheet");
  assert.deepEqual(a.ids, ["discount"]);
  assert.deepEqual(b.ids, ["discount"]);
  assert.equal(a.pending, 1);
  assert.equal(b.pending, 0);
  assert(
    a.text.includes("Discount approval") &&
      a.text.includes("Show 1 more warning")
  );
  assert(!(b.text.includes("Show") || b.text.includes("museum")));
  assert(!(a.overflow || b.overflow), "Horizontal overflow");
  assert.deepEqual(b.history, ["discount"]);
  browser.send({ type: "toggle", viewer: "ada" });
  const [expanded] = await browser.snapshot();
  assert.deepEqual(expanded.ids, ["discount", "promise"]);
  assert(!expanded.overflow, JSON.stringify(expanded.overflowing));
  both({ type: "alert_retracted", id: "discount" });
  both(discount);
  const [speaker, teammate] = await browser.snapshot();
  assert.deepEqual(speaker.ids, ["promise"]);
  assert.deepEqual(speaker.history, ["promise"]);
  assert.deepEqual(teammate.ids, []);
  assert(!speaker.text.includes("Discount approval"));
  browser.send({ type: "mute", viewer: "ada", value: true });
  const [muted] = await browser.snapshot();
  assert.equal(muted.ids.length, 0);
  assert(!muted.text.includes("museum"));
  const displays = browser.events.map(({ viewer, id, at }) => ({
    viewer,
    id,
    delayMs: Math.round(at - start),
  }));
  assert.equal(displays.filter((d) => d.id === "discount").length, 2);
  assert.equal(
    displays.filter((d) => d.id === "promise" && d.viewer === "ada").length,
    1
  );
  assert.equal(
    displays.filter((d) => d.id === "promise" && d.viewer === "ben").length,
    0
  );
  console.log(
    JSON.stringify({ widths: [a.width, b.width], displays, passed: true })
  );
} finally {
  await browser.close();
}
