import { createHash } from "node:crypto";
import type { Alert, AlertCategory } from "../../../alerts/types";
import { createAlert } from "../../../alerts/types";
import type { SpeakerIdentity } from "../../../transcript/utterances/types";
import type { Outcome, Receipt } from "../../live/checkpoints";
import { SILENT_COLLABORATOR_THRESHOLDS } from "../../speculative/types";
import type { Tier4Response } from "../../types";

export const MIN_TIER4_SURFACING_CONFIDENCE = 0.45;

export const TIER4_CATEGORY_TITLE: Record<AlertCategory, string> = {
  self_contradiction: "Contradiction",
  team_inconsistency: "Team inconsistency",
  risky_commitment: "Risky commitment",
  scope_creep: "Scope creep",
  client_backtrack: "Client backtrack",
  missing_clarity: "Needs clarity",
  information_risk: "Information risk",
  tone_warning: "Tone caution",
  pressure_detected: "Pressure tactic",
  policy_violation: "Policy risk",
  client_disengagement: "Possible disengagement",
  undiscussed_agenda: "Undiscussed agenda",
};

export function shouldTier4Respond(response: Tier4Response): boolean {
  if (response.alertType === "none" || !response.shouldSurface) {
    return false;
  }

  const threshold = getCategoryThreshold(response.alertType as AlertCategory);
  if (response.confidence < threshold) {
    return false;
  }

  const msg = response.message.trim();
  if (!msg) {
    return false;
  }

  const surfaceReason = response.surfaceReason?.trim() ?? "";
  if (!surfaceReason) {
    return false;
  }

  const sug =
    typeof response.suggestion === "string" ? response.suggestion.trim() : "";
  if (!sug) {
    return false;
  }

  return true;
}

export function getCategoryThreshold(category: AlertCategory): number {
  return (
    SILENT_COLLABORATOR_THRESHOLDS[category] ?? MIN_TIER4_SURFACING_CONFIDENCE
  );
}

// The rule's evidence ID is stable across prompt positions. A later correction
// can move the claim, so use the original turn, claim and category for lookup.
export function sameRuleReceipt(
  trigger: string,
  route: Receipt,
  response: Tier4Response
) {
  return (
    !!response.guardrail &&
    route.id ===
      liveAlertId(trigger, response, route.category, route.claimIndex)
  );
}

function changedRuleRoute(
  prior: Outcome,
  trigger: string,
  response: Tier4Response,
  target: string | undefined
) {
  return [prior.delivered, prior.undelivered, prior.findings].some((routes) =>
    routes?.some(
      (route) =>
        route.claimIndex === response.claimIndex &&
        (route.category !== response.alertType ||
          route.targetUserId !== target) &&
        sameRuleReceipt(trigger, route, response)
    )
  );
}

export function buildAlertFromTier4Response(params: {
  prior?: Outcome;
  response: Tier4Response;
  triggerUtteranceId: string;
  speaker: SpeakerIdentity;
  topicId: string | undefined;
}): Alert | null {
  const { response, triggerUtteranceId, speaker, topicId } = params;

  if (!shouldTier4Respond(response)) {
    return null;
  }

  if (response.alertType === "none") {
    return null;
  }

  const category = response.alertType as AlertCategory;

  const routing = response.routing;
  const targetUserId = routing === "shared" ? undefined : speaker.userId;
  if (
    routing !== "shared" &&
    (speaker.type !== "TEAM" ||
      !targetUserId ||
      (response.targetUserId && response.targetUserId !== targetUserId))
  ) {
    return null;
  }

  if (
    params.prior &&
    response.guardrail &&
    changedRuleRoute(params.prior, triggerUtteranceId, response, targetUserId)
  ) {
    return null;
  }

  const title = TIER4_CATEGORY_TITLE[category];

  const identity =
    response.claimIndex === undefined
      ? {}
      : {
          id: liveAlertId(triggerUtteranceId, response),
          claimIndex: response.claimIndex,
        };
  return createAlert({
    ...identity,
    issue: response.issue,
    guardrail: response.guardrail,
    category,
    severity: response.severity,
    speaker,
    triggerUtteranceId,
    title,
    message: response.message,
    surfaceReason: response.surfaceReason,
    suggestion: response.suggestion,
    routing,
    targetUserId,
    confidence: response.confidence,
    triggerTier: 4,
    topicId: topicId ?? "",
    reasoning: response.reasoning,
    status: "pending",
    timestamp: Date.now(),
  });
}

function liveAlertId(
  trigger: string,
  response: Tier4Response,
  category = response.alertType,
  claimIndex = response.claimIndex
) {
  const key = JSON.stringify([
    trigger,
    claimIndex,
    category,
    response.evidenceId,
    ...(response.guardrail || response.assuranceOffset === undefined
      ? []
      : [response.assuranceEvidenceId, response.assuranceOffset]),
    ...(response.evidenceClause === undefined ? [] : [response.evidenceClause]),
  ]);
  return `alert_${createHash("sha256").update(key).digest("base64url").slice(0, 24)}`;
}
