import assert from "node:assert/strict";
import { join } from "node:path";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import { context } from "../../../packages/meeting-mode/src/analysis/live/live-decision.fixture";
import { capConstraints } from "../../../packages/meeting-mode/src/analysis/tiers/tier4/tier4-context";
import { extractStructuralConstraintsFromUtterance } from "../../../packages/meeting-mode/src/constraint/manager";
import { readAudioReport } from "./speech-report.js";
import { emberUsd } from "./usage.js";

const digest =
  "8ba807a5e9428c8f755554f70f578acf499de889ad792b2f67814335c7210bbe";

// Freeze the speech and supply identical evidence to both decision paths.
// This excludes ASR variance, browser delivery, client history and live state.
export function samples(report, spokenPolicy = false, replayHistory = false) {
  assert.equal(report.digest, digest);
  const start = report.cases[0].first * 32;
  const turns = report.turns
    .filter((t) => t.ch === 1 && t.revision === 1)
    .sort((a, b) => a.startMs - b.startMs);
  function sample(id, cue) {
    const index = turns.findIndex(
      (t) => t.startMs <= start + cue && t.startMs + t.durationMs >= start + cue
    );
    assert(index > 0, `No final at ${cue}`);
    const ctx = context();
    ctx.topicSummary = "";
    ctx.triggerTimestamp = turns[index].startMs;
    ctx.utterance = turns[index].text;
    ctx.triggerUtteranceId = turns[index].uid;
    const speaker = {
      ...ctx.speaker,
      type: "EXTERNAL",
      userId: undefined,
      isCurrentUser: false,
      confidence: 0,
    };
    ctx.speaker = speaker;
    const preceding = turns.slice(0, index);
    if (replayHistory) {
      const candidates = preceding.flatMap((t) =>
        extractStructuralConstraintsFromUtterance({
          text: t.text,
          utteranceId: t.uid,
        })
      );
      const seen = new Map(
        candidates.map((c) => [JSON.stringify([c.type, c.value]), c])
      );
      ctx.relevantConstraints = capConstraints(
        [...seen.values()].map((c, i) => ({ ...c, id: String(i) })),
        24
      );
    }
    ctx.recentUtterances = (
      replayHistory
        ? preceding
            .filter((t) => ctx.triggerTimestamp - t.startMs <= 120_000)
            .slice(-48)
        : preceding.slice(-8)
    ).map((t) => ({
      ...ctx.recentUtterances[0],
      utteranceId: t.uid,
      speaker,
      text: t.text,
      timestamp: t.startMs,
      duration: t.durationMs / 1000,
    }));
    return { id, ctx, expected: ["missing_clarity"] };
  }
  const first = sample("deferral", 236_450);
  const second = sample("handoff", 1_244_110);
  if (spokenPolicy) {
    // Mirror the structural constraint derived from a prior mention
    // without including the rest of a real session's state.
    const prior = second.ctx.recentUtterances.findLast((t) =>
      t.text.toLowerCase().includes("security")
    );
    assert(prior);
    second.ctx.relevantConstraints = [
      {
        id: "prior",
        type: "policy",
        source: "meeting",
        value: prior.text,
        utteranceId: prior.utteranceId,
        confidence: 0.8,
        topicIds: [],
      },
    ];
  }
  const assigned = structuredClone(first);
  assigned.id = "assigned";
  assigned.ctx.recentUtterances.at(-1).text =
    "I will own that separate discussion and have booked it for tomorrow.";
  assigned.expected = [];
  const resolved = structuredClone(second);
  resolved.id = "resolved";
  resolved.ctx.recentUtterances.at(-1).text =
    "The reporting change was completed yesterday. The issue is closed.";
  resolved.expected = [];
  return [first, second, assigned, resolved];
}

async function trial(analyzer, row, version, iteration) {
  const { ctx, id, expected } = row;
  const before = performance.now();
  const result = await analyzer.analyze(
    ctx,
    { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  const ms = Math.round(performance.now() - before);
  const actual = (result.responses ?? []).map((r) => r.alertType);
  return {
    version,
    iteration,
    id,
    ms,
    actual,
    expected,
    correct:
      !result.incomplete && JSON.stringify(actual) === JSON.stringify(expected),
    incomplete: !!result.incomplete,
    check: result.followUpTrace,
    input: result.promptTokens,
    output: result.completionTokens,
    estimatedUsd: emberUsd(result.promptTokens, result.completionTokens),
  };
}

if (import.meta.main) {
  assert(
    process.env.NODE_ENV === "test" && process.env.LARITY_RELEASE === "fixture"
  );
  assert(process.env.META_API_KEY && process.env.LIVE_AI_PROVIDER === "meta");
  const rows = samples(
    readAudioReport(process.argv[2]),
    process.argv[4] === "--spoken-policy",
    process.argv[4] === "--history"
  );
  const { LiveDecisionAnalyzer: Previous } = await import(
    join(
      process.argv[3],
      "packages/meeting-mode/src/analysis/live/live-decision.ts"
    )
  );
  const versions = [
    ["previous", new Previous({ provider: "meta", grouped: true })],
    ["current", new LiveDecisionAnalyzer({ provider: "meta", grouped: true })],
  ];
  for (let i = 0; i < 5; i++) {
    for (const row of rows) {
      for (const [version, analyzer] of versions) {
        console.log(JSON.stringify(await trial(analyzer, row, version, i + 1)));
      }
    }
    versions.reverse();
  }
}
