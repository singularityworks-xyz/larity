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
