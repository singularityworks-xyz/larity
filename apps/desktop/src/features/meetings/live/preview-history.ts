import type {
  AlertCategory,
  AlertSeverity,
  MeetingAlert,
} from "../alerts/types";

const samples: [AlertCategory, AlertSeverity, string, string][] = [
  [
    "risky_commitment",
    "high",
    "Friday’s rollout is still tentative.",
    "Check with engineering before confirming the date to Maya.",
  ],
  [
    "scope_creep",
    "medium",
    "The pilot now includes a second team.",
    "Confirm whether Operations needs a separate onboarding session.",
  ],
  [
    "missing_clarity",
    "low",
    "The pilot has no success criteria yet.",
    "Ask how much time each approval should save.",
  ],
  [
    "policy_violation",
    "high",
    "The proposed discount needs approval.",
    "Check with Finance before quoting 20% off the annual plan.",
  ],
  [
    "team_inconsistency",
    "medium",
    "Two migration estimates came up.",
    "Daniel estimated three days. Priya allowed a full week.",
  ],
  [
    "information_risk",
    "critical",
    "Sample records contain customer emails.",
    "Use the anonymized dataset for the demo.",
  ],
  [
    "client_backtrack",
    "medium",
    "Atlas is reconsidering annual billing.",
    "Ask if quarterly invoices would fit their budget cycle.",
  ],
  [
    "undiscussed_agenda",
    "low",
    "Security review is still on the agenda.",
    "Leave five minutes for the SSO requirements.",
  ],
  [
    "missing_clarity",
    "medium",
    "Who signs off on the data transfer?",
    "Ask Maya to introduce the security lead.",
  ],
  [
    "pressure_detected",
    "high",
    "Procurement wants a price today.",
    "Offer a written estimate with a clear expiry date.",
  ],
  [
    "scope_creep",
    "medium",
    "Custom reporting came up again.",
    "Separate the dashboard request from the pilot deliverables.",
  ],
  [
    "risky_commitment",
    "high",
    "Weekend support isn’t in the plan.",
    "Confirm coverage hours before committing to launch support.",
  ],
  [
    "self_contradiction",
    "medium",
    "Seat counts changed from 40 to 60.",
    "Check whether contractors are included in the new total.",
  ],
  [
    "missing_clarity",
    "low",
    "The pilot region is undecided.",
    "Confirm whether the London team joins the first wave.",
  ],
  [
    "undiscussed_agenda",
    "low",
    "Atlas wants a shorter discovery call.",
    "Prioritize the approval workflow and move training to a follow-up.",
  ],
];

export function previewHistory(now: number): MeetingAlert[] {
  return samples.map(([category, severity, message, suggestion], index) => ({
    id: `past-${index}`,
    category,
    severity,
    message,
    suggestion,
    title: message,
    timestamp: now - (index + 1) * 80_000,
    routing: "personal",
    isShared: false,
    triggerTier: 2,
    confidence: 0.94,
  }));
}
