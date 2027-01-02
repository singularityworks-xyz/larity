import assert from "node:assert/strict";
import { sleep } from "bun";
import { openRenderer } from "./browser.js";
import { validReasonBox } from "./display.js";

const dualUrgent = process.argv.includes("--dual-urgent");
const sessionId = "meeting";
const viewer = (userId) => ({
  sessionId,
  userId,
  disableExpiry: !dualUrgent,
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
  dualUrgent,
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
  assert.deepEqual(a.ids, dualUrgent ? ["discount", "promise"] : ["discount"]);
  assert.deepEqual(b.ids, ["discount"]);
  assert.equal(a.pending, dualUrgent ? 0 : 1);
  assert.equal(b.pending, 0);
  assert(
    a.text.includes("Discount approval") &&
      a.text.includes("Show 1 more warning") === !dualUrgent
  );
  assert(!(b.text.includes("Show") || b.text.includes("museum")));
  assert(!(a.overflow || b.overflow), "Horizontal overflow");
  assert.deepEqual(b.history, ["discount"]);
  if (dualUrgent) {
    assert.deepEqual(a.visibleReasons, ["discount", "promise"]);
    assert.deepEqual(b.visibleReasons, ["discount"]);
    await browser.snapshot();
    assert(
      browser.events.some((e) => e.id === "promise" && e.viewer === "ada")
    );
    assert(
      browser.events.some((e) => e.id === "discount" && e.viewer === "ada")
    );
  } else {
    browser.send({ type: "toggle", viewer: "ada" });
  }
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
  assert.deepEqual(
    browser.removals.map((r) => [r.viewer, r.id, r.status]).sort(),
    [
      ["ada", "discount", "removed"],
      ["ben", "discount", "removed"],
    ]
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
  if (dualUrgent) {
    await checkIssueVersions(browser);
  }
  await checkUrgentPair(browser);
  await checkClippedReason(browser);
  await checkSpokenNames(browser);
  console.log(
    JSON.stringify({
      dualUrgent,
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

async function checkUrgentPair(renderer) {
  const viewer = "ada";
  const send = (type, extra = {}) => renderer.send({ type, viewer, ...extra });
  const state = async () => (await renderer.snapshot())[0];
  send("mute", { value: false });
  for (const reverse of [true, false]) {
    send("clear");
    const guarantee = {
      ...date,
      id: `guarantee-${reverse}`,
      category: "risky_commitment",
      surfaceReason: "The outcome was guaranteed without conditions.",
    };
    const conflict = {
      ...date,
      id: `conflict-${reverse}`,
      surfaceReason: "Check the earlier agreement before changing it.",
    };
    const pair = [guarantee, conflict];
    for (const event of reverse ? pair.toReversed() : pair) {
      renderer.event(viewer, event);
    }
    const initial = await state();
    if (!dualUrgent) {
      assert.deepEqual(initial.visibleReasons, [conflict.id]);
      assert.equal(initial.pending, 1);
      send("toggle");
      assert.deepEqual(
        (await state()).ids.toSorted(),
        pair.map((a) => a.id).toSorted()
      );
      continue;
    }
    assert.deepEqual(
      initial.visibleReasons.toSorted(),
      pair.map((a) => a.id).toSorted()
    );
    assert(!initial.overflow);
    const extra = { ...date, id: `third-${reverse}`, severity: "medium" };
    renderer.event(viewer, extra);
    const collapsed = await state();
    assert.equal(collapsed.pending, 1);
    assert(collapsed.text.includes("Show 1 more warning"));
    send("toggle");
    assert.equal((await state()).ids.length, 3);
    send("toggle");
    assert.equal((await state()).pending, 1);
    send("dismiss", { id: conflict.id });
    assert.deepEqual((await state()).ids, [guarantee.id]);
    send("dismiss", { id: guarantee.id });
    assert.deepEqual((await state()).ids, [extra.id]);
  }
  send("clear");
  if (!dualUrgent) {
    send("mute", { value: true });
    return;
  }
  renderer.event(viewer, { ...date, id: "expire", severity: "low" });
  assert.deepEqual((await state()).ids, ["expire"]);
  await sleep(10_300);
  const expired = await state();
  assert.deepEqual(expired.ids, []);
  assert.deepEqual(expired.history, ["expire"]);
  renderer.event(viewer, { type: "alert_retracted", id: "expire" });
  assert.deepEqual((await state()).history, []);
  assert.equal(
    renderer.removals.find((r) => r.id === "expire")?.status,
    "already_absent"
  );
  send("mute", { value: true });
}

async function checkIssueVersions(renderer) {
  const viewer = "ada";
  renderer.send({ type: "mute", viewer, value: false });
  renderer.send({ type: "clear", viewer });
  const issue = { id: "issue_123456781234567812345678", at: 10, claim: 0 };
  const first = {
    ...date,
    id: "cap1",
    issue,
    surfaceReason: "The Atlas cap is now $200 per day.",
  };
  const next = {
    ...first,
    id: "cap2",
    issue: { ...issue, at: 20 },
    surfaceReason: "The Atlas cap is now $100 per day.",
  };
  renderer.event(viewer, first);
  const [initial] = await renderer.snapshot();
  assert.deepEqual(initial.visibleReasons, ["cap1"]);
  for (const event of [next, first, next]) {
    renderer.event(viewer, event);
  }
  renderer.event(viewer, { type: "alert_retracted", id: "cap1" });
  const [current, team] = await renderer.snapshot();
  assert.deepEqual(current.visibleReasons, ["cap2"]);
  assert.deepEqual(current.history, ["cap2"]);
  assert.equal(current.pending, 0);
  assert(current.text.includes("$100") && !current.text.includes("$200"));
  assert(!team.text.includes("Atlas"));
  renderer.event(viewer, { type: "alert_retracted", id: "cap2" });
  renderer.event(viewer, { ...first, id: "old-retry" });
  const [closed] = await renderer.snapshot();
  assert.deepEqual(closed.ids, []);
  assert.deepEqual(closed.history, []);
}

async function checkClippedReason(renderer) {
  const viewer = "ada";
  const id = "obscured";
  renderer.send({ type: "mute", viewer, value: false });
  renderer.send({ type: "clear", viewer });
  const longRule = {
    ...discount.guardrail,
    name: "Approval for international deliveries and shipments ".repeat(18),
  };
  renderer.event(viewer, { ...discount, id, guardrail: longRule });
  const [first] = await renderer.snapshot();
  assert.deepEqual(first.ids, [id]);
  assert.deepEqual(first.visibleReasons, []);
  await renderer.snapshot();
  const receipts = () =>
    renderer.events.filter((e) => e.viewer === viewer && e.id === id);
  assert.equal(
    receipts().length,
    0,
    "Header alone cannot establish reason visibility"
  );
  renderer.send({ type: "showReason", viewer, id });
  const [after] = await renderer.snapshot();
  assert.deepEqual(after.visibleReasons, [id]);
  await renderer.snapshot();
  assert.equal(receipts().length, 1);
  assert(validReasonBox(receipts()[0].reasonBox));
  renderer.send({ type: "clear", viewer });
  renderer.send({ type: "mute", viewer, value: true });
}
