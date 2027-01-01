export const alertExpiryMs = {
  low: 10_000,
  medium: 15_000,
  high: 20_000,
  critical: 30_000,
} as const;

// The shared meeting channel already reaches the speaker. Publishing the
// same event to both channels would count it twice on that speaker's device.
export const alertPriority = {
  policy_violation: 1,
  information_risk: 2,
  self_contradiction: 3,
  team_inconsistency: 4,
  client_backtrack: 5,
  pressure_detected: 6,
  risky_commitment: 7,
  scope_creep: 8,
  tone_warning: 9,
  client_disengagement: 10,
  missing_clarity: 11,
  undiscussed_agenda: 12,
} as const;
export type AlertCategory = keyof typeof alertPriority;
export function personalCategory(category: unknown) {
  return (
    category === "self_contradiction" ||
    category === "risky_commitment" ||
    category === "tone_warning"
  );
}
export interface AlertGuardrail {
  clientId: string | null;
  id: string;
  name: string;
  ruleType: string;
  scope: "organization" | "client";
  severity: "BLOCK" | "WARNING" | "INFO";
}

// Acknowledges acceptance by the client alert queue. The delivery ID belongs
// to a single socket and attempt, and is never part of the stored finding.
export interface AlertAcknowledgement {
  deliveryId: string;
  id: string;
  type: "alert_ack";
}
export function alertAcknowledgement(
  event: Record<string, unknown>
): AlertAcknowledgement | undefined {
  const { id, deliveryId } = event;
  if (
    typeof id === "string" &&
    id &&
    typeof deliveryId === "string" &&
    deliveryId.length === 36
  ) {
    return { type: "alert_ack", id, deliveryId };
  }
}

// Delivery IDs acknowledge individual revisions. This opaque key groups
// revisions of one verified obligation within the recipient's meeting.
export interface AlertIssue {
  at: number;
  claim: number;
  id: string;
}
const issueKey = /^issue_[a-zA-Z0-9_-]{24}$/u;
export function parseAlertIssue(value: unknown): AlertIssue | undefined {
  if (!value || typeof value !== "object") {
    return;
  }
  const { id, at, claim } = value as Record<string, unknown>;
  if (
    typeof id === "string" &&
    issueKey.test(id) &&
    typeof at === "number" &&
    Number.isSafeInteger(at) &&
    at >= 0 &&
    typeof claim === "number" &&
    Number.isSafeInteger(claim) &&
    claim >= 0
  ) {
    return { id, at, claim };
  }
}

export function newerIssue(next: AlertIssue, previous: AlertIssue) {
  return (
    next.at > previous.at ||
    (next.at === previous.at && next.claim > previous.claim)
  );
}
