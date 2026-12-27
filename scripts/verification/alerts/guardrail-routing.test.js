import { expect, test } from "bun:test";
import { createPolicyGuardrailSchema } from "../../../apps/control/src/features/clients/guardrails/policy-guardrail.validator";
import { mapBackendAlertToMeetingAlert } from "../../../apps/desktop/src/features/meetings/alerts/mapper";
import { selectGuardrails } from "../../../packages/meeting-mode/src/analysis/live/guardrails";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import { context } from "../../../packages/meeting-mode/src/analysis/live/live-decision.fixture";
import { buildAlertFromTier4Response } from "../../../packages/meeting-mode/src/analysis/tiers/tier4/tier4-alert";

const orgId = "123e4567-e89b-12d3-a456-426614174001";
const clientId = "123e4567-e89b-12d3-a456-426614174002";
const examples = [
  [
    "policy_violation",
    "shared",
    "Discounts above ten percent require approval.",
    "Give the hotel 18% off.",
  ],
  [
    "risky_commitment",
    "personal",
    "Never guarantee free implementation support.",
    "I guarantee free implementation support.",
  ],
  [
    "information_risk",
    "shared",
    "Do not disclose customer passwords.",
    "I disclosed customer passwords.",
  ],
  [
    "tone_warning",
    "personal",
    "Do not use aggressive tone.",
    "That is a foolish idea.",
  ],
  [
    "pressure_detected",
    "shared",
    "No ultimatum is permitted.",
    "Accept this deadline or leave.",
  ],
];

// Model output supplies a generic citation. The rule determines severity,
// the assigned category determines visibility and repeated citations collapse.
const citation = {
  kind: "policy_violation",
  confidence: 0.99,
  severity: "high",
  claim: 0,
  ref: 1,
};
const analyzer = new LiveDecisionAnalyzer({
  grouped: true,
  provider: "meta",
  invoke: () =>
    Promise.resolve({
      text: JSON.stringify({ risks: [citation, citation] }),
      promptTokens: 1,
      completionTokens: 1,
    }),
});

async function decide(rule, text, external) {
  const ctx = context();
  ctx.recentUtterances = [];
  ctx.utterance = text;
  if (external) {
    ctx.speaker = { ...ctx.speaker, type: "EXTERNAL", userId: undefined };
  }
  const payload = {
    clientId,
    activePolicyGuardrails: [
      { ...rule, id: "inactive", isActive: false },
      { ...rule, id: "moved", clientId: "another-client" },
      rule,
    ],
  };
  ctx.relevantConstraints = selectGuardrails(payload, text, [], 24).rules;
  expect(ctx.relevantConstraints).toHaveLength(1);
  const { responses } = await analyzer.analyze(
    ctx,
    { utterance: text, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  expect(responses).toHaveLength(1);
  const alert = buildAlertFromTier4Response({
    response: responses[0],
    triggerUtteranceId: ctx.triggerUtteranceId,
    speaker: ctx.speaker,
  });
  return { ...alert, grouped: true, sessionId: ctx.sessionId };
}

const levels = { INFO: "low", WARNING: "high", BLOCK: "critical" };
for (const [severity, level] of Object.entries(levels)) {
  for (const scope of ["organization", "client"]) {
    for (const [category, routing, description, text] of examples) {
      test(`${scope} ${severity} custom rule routes as ${category}`, async () => {
        const input = createPolicyGuardrailSchema.parse({
          orgId,
          clientId: scope === "client" ? clientId : undefined,
          name: "Configured rule",
          description,
          ruleType: "CUSTOM",
          severity,
        });
        const rule = { ...input, id: "rule", clientId: input.clientId ?? null };
        const packet = await decide(
          rule,
          text,
          category === "pressure_detected"
        );
        const view = (userId) =>
          mapBackendAlertToMeetingAlert(packet, { userId, sessionId: "s" });
        const expected = {
          category,
          routing,
          severity: level,
          guardrail: {
            id: rule.id,
            name: rule.name,
            severity,
            scope,
            clientId: rule.clientId,
          },
        };
        expect(view("ada")).toMatchObject(expected);
        if (routing === "personal") {
          expect(view("ben")).toBeNull();
        } else {
          expect(view("ben")).toMatchObject(expected);
        }
      });
    }
  }
}
