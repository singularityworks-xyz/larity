import { strict as assert } from "node:assert/strict";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import { SpeakerStateTracker } from "../../../packages/meeting-mode/src/analysis/speaker-state/tracker";
import { buildAlertFromTier4Response } from "../../../packages/meeting-mode/src/analysis/tiers/tier4/tier4-alert";
import { cases, periodCases, reference, rules } from "./english.js";

const speaker = {
  type: "TEAM",
  userId: "ada",
  speakerId: "1",
  confidence: 1,
  name: "Ada",
  isCurrentUser: true,
  diarizationIndices: [0],
};
const external = {
  ...speaker,
  type: "EXTERNAL",
  userId: undefined,
  speakerId: "3",
  isCurrentUser: false,
  name: "Charlie",
};
const teammate = {
  ...speaker,
  userId: "ben",
  speakerId: "2",
  name: "Ben",
  isCurrentUser: false,
};
const constraintsFor = (policies) =>
  policies.map((rule) => ({
    id: `preloaded-guardrail-${rule.id}`,
    type: "policy",
    value: `${rule.name}: ${rule.description}`,
    severity: rule.severity,
    source: "preloaded",
    confidence: 1,
    topicIds: [],
    guardrail: {
      id: rule.id,
      name: rule.name,
      severity: rule.severity,
      scope: "organization",
      clientId: null,
      ruleType: rule.ruleType ?? "CUSTOM",
    },
  }));
const neutral = {
  intent: "general",
  commitmentType: null,
  tone: "neutral",
  riskSignals: [],
  extractedData: {},
  confidence: 1,
};
export function contextFor(item, policies = rules) {
  const current = item.role === "external" ? external : speaker;
  const prior = item.role === "teammate" ? teammate : current;
  return {
    utterance: item.text,
    sessionId: item.id,
    triggerUtteranceId: "current",
    speaker: current,
    topicSummary: "Delivery",
    tier2Classification: neutral,
    tier1Result: {
      detections: [],
      blocklistHit: false,
      technicalHit: false,
      pricingHit: false,
    },
    matchedCommitments: [],
    matchedHistoricalItems: [],
    relevantConstraints: constraintsFor(policies),
    recentUtterances: item.prior
      ? [
          {
            text: item.prior,
            speaker: prior,
            utteranceId: "baseline",
            timestamp: 0,
            duration: 1,
            sessionId: item.id,
          },
        ]
      : [],
  };
}

export function replayState(item) {
  const tracker = new SpeakerStateTracker();
  const { id } = item;
  const disengaged = id === "client_disengagement";
  const turn = {
    sessionId: id,
    speaker:
      disengaged || item.control === "client_disengagement"
        ? external
        : speaker,
    topicId: "next",
    text: item.text,
    wordCount: disengaged ? 1 : 12,
  };
  const topic = id === "missing_clarity" || item.control === "missing_clarity";
  const classification = {
    ...neutral,
    topicDelta: topic ? { labelHint: "next" } : undefined,
  };
  const done = id !== "missing_clarity";
  const topics = [
    {
      topicId: "prior",
      label: "Delivery",
      commitmentsMentioned: [],
      utteranceCount: 5,
      completeness: { hasOwner: done, hasDeadline: done, hasActionItems: true },
    },
    { topicId: "next", label: "Pricing" },
  ];
  const end =
    id === "undiscussed_agenda" || item.control === "undiscussed_agenda";
  if (topic) {
    const earlier = {
      ...turn,
      utteranceId: `${id}:0`,
      topicId: "prior",
      timestamp: 0,
    };
    tracker.ingest(id, earlier, neutral);
    tracker.checkAlerts(id, earlier, topics, [], false);
  }
  let latest;
  for (const [i, tone] of (id === "tone_warning"
    ? ["neutral", "defensive", "aggressive"]
    : new Array(5).fill("neutral")
  ).entries()) {
    latest = {
      ...turn,
      utteranceId: `${id}:${i + 1}`,
      timestamp: 1000 * (i + 1),
    };
    tracker.ingest(id, latest, { ...classification, tone });
  }
  assert(latest);
  const result = tracker.checkAlerts(
    id,
    latest,
    topics,
    [id === "undiscussed_agenda" ? "Renewal" : "Delivery"],
    end
  );
  tracker.closeSession(id);
  return result;
}

export async function replayDecision(analyzer, item, policies = rules) {
  const context = contextFor(item, policies);
  const start = performance.now();
  const result = await analyzer.analyze(
    context,
    { speaker: context.speaker, utterance: item.text, recentSameSpeaker: [] },
    new AbortController().signal
  );
  const elapsed = Math.round(performance.now() - start);
  const responses =
    result.responses ?? (result.response ? [result.response] : []);
  const alerts = responses
    .map((response) =>
      buildAlertFromTier4Response({
        response,
        speaker: context.speaker,
        triggerUtteranceId: "current",
      })
    )
    .filter(Boolean);
  return {
    id: item.id,
    called: true,
    elapsed,
    prompt: result.promptTokens,
    completion: result.completionTokens,
    failed: result.incomplete || !(result.response || result.responses),
    alerts: alerts.map((a) => ({
      category: a.category,
      recipient: a.routing === "personal" ? a.targetUserId : "team",
      ruleId: a.guardrail?.id,
      ruleName: a.guardrail?.name,
      severity: a.severity,
      claimIndex: a.claimIndex,
      reason: a.reasoning,
    })),
  };
}

export function decisionMatches(item, result, policies = rules) {
  if (result.failed || result.alerts.length !== item.expected.length) {
    return false;
  }
  const observed = [...result.alerts];
  return item.expected.every((label) => {
    const rule = policies.find((r) => r.id === label.ruleId);
    const recipient = label.recipient === "speaker" ? "ada" : "team";
    const match = observed.findIndex(
      (alert) =>
        alert.category === label.category &&
        (item.state ||
          (alert.recipient === recipient &&
            alert.ruleId === label.ruleId &&
            (!rule ||
              (alert.ruleName === rule.name &&
                alert.severity ===
                  { BLOCK: "critical", WARNING: "high", INFO: "low" }[
                    rule.severity
                  ]))))
    );
    if (match === -1) {
      return false;
    }
    observed.splice(match, 1);
    return true;
  });
}

if (import.meta.main) {
  assert.equal(process.env.LIVE_AI_PROVIDER, "meta");
  assert(
    process.env.META_API_KEY,
    "Supply META_API_KEY for billable synthetic text replay"
  );
  assert(process.argv.includes("--live"), "Requires --live");
  const analyzer = new LiveDecisionAnalyzer();
  const selected = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const fixtures = process.argv.includes("--periods") ? periodCases : cases;
  const suite = fixtures.filter(
    (item) => !selected.length || selected.includes(item.id)
  );
  assert(suite.length > 0, "No matching cases");
  let failures = 0;
  for (const item of suite) {
    const result = item.state
      ? { id: item.id, called: false, alerts: replayState(item) }
      : await replayDecision(analyzer, item);
    const expected = item.expected.map((r) => r.category).sort();
    const passed = decisionMatches(item, result);
    if (!passed) {
      failures++;
    }
    console.log(JSON.stringify({ ...result, expected, passed }));
  }
  console.log(
    JSON.stringify({
      reference,
      cases: suite.length,
      failures,
      scope: "text and state detectors only",
    })
  );
  if (failures) {
    process.exitCode = 1;
  }
}
