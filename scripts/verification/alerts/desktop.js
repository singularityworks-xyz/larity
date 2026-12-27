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
const accepted = [];
const sent = new Set();
const browser = await openRenderer([viewer("ada"), viewer("ben")], {
  accepted(who, receipt) {
    assert.equal(receipt.type, "alert_ack");
    assert(sent.delete(receipt.deliveryId));
    accepted.push([who, receipt.id]);
  },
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
    const deliveryId = crypto.randomUUID();
    sent.add(deliveryId);
    browser.event(who, { ...event, deliveryId });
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
  assert.deepEqual(accepted, [
    ["ada", "promise"],
    ["ada", "discount"],
    ["ben", "discount"],
    ["ada", "discount"],
    ["ben", "discount"],
  ]);
  assert.equal(
    sent.size,
    1,
    "The wrong viewer cannot accept a private warning"
  );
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
  assert.equal(
    accepted.length,
    9,
    "Both viewers accept a withdrawal and ignore a late duplicate"
  );
  assert.equal(sent.size, 1);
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
  await checkSpokenNames(browser);
  console.log(
    JSON.stringify({
      spokenNames: true,
      widths: [a.width, b.width],
      displays,
      passed: true,
    })
  );
} finally {
  await browser.close();
}

async function checkSpokenNames(renderer) {
  const remote = {
    speakerId: "spk_1003",
    name: "Speaker 4",
    type: "EXTERNAL",
    isCurrentUser: false,
    diarizationIndices: [1003],
    confidence: 0,
  };
  const local = {
    speakerId: "spk_0",
    userId: "ada",
    name: "Ada Hart",
    isHost: true,
    isCurrentUser: true,
    type: "TEAM",
    diarizationIndices: [0],
    confidence: 1,
  };
  const send = (speaker, id, text) => {
    for (const viewer of ["ada", "ben"]) {
      renderer.send({
        type: "turn",
        viewer,
        turn: { sessionId, utteranceId: id, speaker, text, timestamp: 1000 },
      });
    }
  };
  send(local, "1", "Welcome.");
  send(remote, "2", "Hi. This is Sam Baker.");
  const [ada, ben] = await renderer.snapshot();
  assert(ada.text.includes("YOU") && !ada.text.includes("Ada Hart"));
  assert(ben.text.includes("Ada Hart") && !ben.text.includes("YOU"));
  for (const screen of [ada, ben]) {
    assert(
      screen.text.includes("Speaker 4") &&
        screen.text.includes("Possibly Sam Baker")
    );
  }
  send(
    { ...remote, confidence: 1, name: "Sam Baker" },
    "2",
    "Hi. This is Sam Baker."
  );
  for (const screen of await renderer.snapshot()) {
    assert(
      !(screen.text.includes("Possibly") || screen.text.includes("Speaker 4"))
    );
    assert.equal(screen.text.split("Sam Baker").length, 3);
    assert(!screen.overflow, JSON.stringify(screen.overflowing));
  }
  both({ ...discount, id: "during-transcript" });
  const [quiet, active] = await renderer.snapshot();
  assert(!quiet.ids.length && active.ids.includes("during-transcript"));
  renderer.send({ type: "mute", viewer: "ada", value: false });
  for (const screen of await renderer.snapshot()) {
    assert(screen.speakers.includes("Sam Baker"));
    assert(screen.ids.includes("during-transcript"));
  }
}
