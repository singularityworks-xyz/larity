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
