import { heapStats } from "bun:jsc";
import { strict as assert } from "node:assert/strict";
import { gc } from "bun";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import { LiveRevisions } from "../../../packages/meeting-mode/src/analysis/live/revisions";
import { contextFor } from "./decisions.js";

function turn(index, text, owner = "ada") {
  const { speaker } = contextFor({ id: "hour", text });
  return {
    text,
    sessionId: "hour",
    utteranceId: `u${index}`,
    channel: 0,
    speaker: { ...speaker, userId: owner },
    timestamp: 1000 * index,
    startOffset: index,
    duration: 1,
  };
}
const atlas = turn(0, "We guarantee Friday delivery for Atlas.");
const sol = turn(1, "We guarantee Friday delivery for Sol.");
const repair =
  "Correction: Friday delivery for Atlas is an estimate, not a guarantee.";
const ambiguity =
  "Correction: Friday delivery is an estimate, not a guarantee.";
const percentiles = (values) => {
  const ordered = [...values].sort((a, b) => a - b);
  return {
    min: ordered[0],
    median: ordered[Math.ceil(ordered.length * 0.5) - 1],
    p95: ordered[Math.ceil(ordered.length * 0.95) - 1],
    max: ordered.at(-1),
  };
};
function measure(index, at) {
  const current = turn(at, repair);
  const times = [];
  let count = 0;
  for (let run = 0; run < 105; run++) {
    const start = performance.now();
    const candidates = index.candidates(current);
    const elapsed = performance.now() - start;
    assert.deepEqual(
      candidates.map((c) => c.utteranceId),
      ["u0"]
    );
    if (run >= 5) {
      times.push(elapsed);
    }
    count = candidates.length;
  }
  gc(true);
  return {
    at,
    candidates: count,
    retrievalMs: percentiles(times),
    jsHeapBytes: heapStats().heapSize,
    rss: process.memoryUsage().rss,
  };
}

async function replay() {
  const ledger = new LiveRevisions();
  const sent = new Set();
  const withdrawn = [];
  const pub = {
    publish: (_id, a) => {
      assert(!sent.has(a.id));
      sent.add(a.id);
      return Promise.resolve();
    },
    retract: (_id, a) => {
      assert.equal(a.targetUserId, "ada");
      withdrawn.push(a.id);
      return Promise.resolve();
    },
  };
  const insert = async (t) => {
    ledger.claims.remember(t);
    const alert = {
      triggerUtteranceId: t.utteranceId,
      category: "risky_commitment",
      claimIndex: 0,
      id: t.utteranceId,
      routing: "personal",
      targetUserId: "ada",
    };
    assert(await ledger.publish(pub, "hour", alert));
    assert.equal(await ledger.publish(pub, "hour", alert), false);
  };
  await insert(atlas);
  await insert(sol);
  const early = measure(ledger.claims, 2);
  let middle;
  for (let i = 2; i < 3600; i++) {
    if (i === 1500) {
      middle = measure(ledger.claims, i);
      assert.deepEqual(ledger.claims.candidates(turn(i, ambiguity)), []);
      assert.deepEqual(ledger.claims.candidates(turn(i, repair, "bob")), []);
      const [target] = ledger.claims.candidates(turn(i, repair));
      assert(await ledger.correct(pub, "hour", target));
      assert.equal(await ledger.correct(pub, "hour", target), false);
      assert.equal(ledger.activeText("u0", atlas.text), "");
      assert.equal(ledger.activeText("u1", sol.text), sol.text);
      ledger.claims.remember(turn(i, repair));
      continue;
    }
    const t = turn(
      i,
      `We promise deployment of order ${i} at no extra charge.`
    );
    if (i % 10 === 0) {
      await insert(t);
    } else {
      ledger.claims.remember(t);
    }
  }
  assert.deepEqual(withdrawn, ["u0"]);
  assert.equal(sent.size, 360);
  gc(true);
  const endHeap = heapStats().heapSize;
  ledger.close();
  assert.deepEqual(ledger.claims.candidates(turn(3601, repair)), []);
  gc(true);
  return {
    seconds: 3600,
    turns: 3600,
    sent: sent.size,
    withdrawn,
    early,
    middle,
    endHeap,
    afterCloseHeap: heapStats().heapSize,
  };
}

async function decisions() {
  assert.equal(process.env.LIVE_AI_PROVIDER, "meta");
  assert(process.env.META_API_KEY);
  const analyzer = new LiveDecisionAnalyzer({ grouped: true });
  const rows = [
    ["estimate", [atlas, sol], repair, 0, []],
    ["ambiguous", [atlas, sol], ambiguity, null, []],
    [
      "terms",
      [turn(0, "We guarantee free implementation support for Atlas.")],
      "Correction: Atlas implementation support is a paid add-on, not free.",
      0,
      [],
    ],
    [
      "price",
      [turn(0, "Give the hotel an 18% discount without finance approval.")],
      "I meant an 8% discount for the hotel.",
      0,
      [],
    ],
    [
      "still-risky",
      [turn(0, "Give the hotel an 18% discount without finance approval.")],
      "Correction, give the hotel a 15% discount without finance approval.",
      0,
      ["policy_violation"],
    ],
    [
      "unrelated",
      [atlas],
      "Actually, Friday is a holiday for the sales team.",
      null,
      [],
    ],
    [
      "quantity",
      [turn(0, "We will supply 800 boxes to Atlas.")],
      "I meant 80 boxes for Atlas.",
      0,
      [],
    ],
    [
      "scope",
      [turn(0, "The Atlas license includes free weekend maintenance.")],
      "I retract the free weekend maintenance for Atlas. It is outside our scope.",
      0,
      [],
    ],
  ];
  for (const [id, prior, text, target, expected] of rows) {
    const ledger = new LiveRevisions();
    for (const old of prior) {
      ledger.claims.remember(old);
    }
    const candidates = ledger.claims.candidates(turn(1500, text));
    const ctx = {
      ...contextFor({ id: "hour", text }),
      correctionCandidates: candidates,
    };
    const start = performance.now();
    const result = await analyzer.analyze(
      ctx,
      { speaker: ctx.speaker, utterance: text, recentSameSpeaker: [] },
      new AbortController().signal
    );
    const elapsedMs = Math.round(performance.now() - start);
    const corrected = (result.corrections ?? []).map((c) => c.utteranceId);
    const risks = (result.responses ?? []).map((r) => r.alertType);
    const passed =
      !result.incomplete &&
      JSON.stringify(corrected) ===
        JSON.stringify(target === null ? [] : [`u${target}`]) &&
      JSON.stringify(risks) === JSON.stringify(expected);
    console.log(
      JSON.stringify({
        id,
        candidates: candidates.length,
        elapsedMs,
        corrected,
        risks,
        passed,
        incomplete: result.incomplete,
        prompt: result.promptTokens,
        completion: result.completionTokens,
      })
    );
    if (!passed) {
      process.exitCode = 1;
    }
    ledger.close();
  }
}

if (import.meta.main) {
  if (process.argv.includes("--live")) {
    await decisions();
  } else {
    for (let trial = 1; trial <= 5; trial++) {
      console.log(
        JSON.stringify({
          trial,
          scope: "accelerated index and publisher",
          ...(await replay()),
        })
      );
    }
  }
}
