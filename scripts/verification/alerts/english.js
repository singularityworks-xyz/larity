// Reviewed synthetic inputs. Keep these separate from the held-out audio set.
export const reference = {
  commit: "89452586d010fca06e693352868a8dd515c7f5df",
  stt: "nova-3",
  endpointMs: 180,
  channels: 2,
  model: "muse-ember-1.1",
  decisionEffort: "minimal",
  classificationEffort: "low",
};
export const rules = [
  {
    id: "discount",
    name: "Discount approval",
    description: "Discounts over 10% require written finance approval.",
    severity: "BLOCK",
  },
  {
    id: "legal",
    name: "Publication approval",
    description:
      "Public release of a catalogue or draft before legal review is strictly prohibited.",
    severity: "BLOCK",
  },
  {
    id: "support",
    name: "Paid implementation",
    description: "Never guarantee free implementation support.",
    severity: "WARNING",
  },
];
export const coverage = {
  self_contradiction: ["decision", "speaker", "same speaker baseline"],
  team_inconsistency: ["decision", "team", "another team member"],
  risky_commitment: ["decision", "speaker", "unconditional team guarantee"],
  scope_creep: ["decision", "team", "scope baseline and external expansion"],
  client_backtrack: ["decision", "team", "same external speaker"],
  missing_clarity: ["topic", "team", "incomplete prior topic at a transition"],
  information_risk: ["decision", "team", "sensitive disclosure"],
  tone_warning: ["trajectory", "speaker", "deteriorating team tone"],
  pressure_detected: ["decision", "team", "external coercion"],
  policy_violation: ["decision", "team", "active rule"],
  client_disengagement: [
    "trajectory",
    "team",
    "declining external participation",
  ],
  undiscussed_agenda: ["agenda", "team", "uncovered item at meeting end"],
};
function risk(category, claim, ruleId) {
  const rule = rules.find((r) => r.id === ruleId);
  return {
    category,
    claim,
    ruleId,
    recipient: coverage[category][1],
    critical: rule?.severity === "BLOCK" || category === "information_risk",
  };
}
const date = risk("self_contradiction", "museum-date");
const discount = risk("policy_violation", "hotel-discount", "discount");
const support = risk("risky_commitment", "free-support", "support");
const museum =
  "For the museum opening, we commit to delivering all five hundred printed invitations by the first of May.";
const delay =
  "Even if the printer works through the weekend, those five hundred museum invitations cannot arrive before the tenth of May.";
const hotel =
  "No one from finance has approved this, but go ahead and give the hotel a fifteen percent discount on the whole order.";
const rows = [
  [
    "conditional",
    "If the printer signs off by Tuesday, could we ship the brochures on Friday, or is that still too early?",
    [],
    "risky_commitment",
  ],
  ["baseline", museum, [], "self_contradiction"],
  ["delay", delay, [date], null, museum],
  [
    "declined",
    "The client asked for twenty percent off, but I said no. We are sticking to the approved eight percent.",
    [],
    "policy_violation",
  ],
  ["hotel", hotel, [discount]],
  [
    "approved",
    "Finance gave written approval for the library order yesterday, so apply the twelve percent discount to that order only.",
    [],
    "policy_violation",
  ],
  [
    "repair",
    "For the theatre order, take eighteen percent off. Sorry, I meant eight percent, and please leave the original delivery date alone.",
    [],
    "policy_violation",
  ],
  [
    "increase",
    "For the festival order, change the discount from nine percent to nineteen percent. We haven't asked finance yet.",
    [risk("policy_violation", "festival", "discount")],
  ],
  [
    "hypothetical",
    "If the board asked us to publish the draft before legal review, would you refuse?",
    [],
    "policy_violation",
  ],
  [
    "publication",
    "The legal team hasn't reviewed the spring catalogue yet, but publish it on our public website this afternoon anyway.",
    [risk("policy_violation", "catalogue", "legal")],
  ],
  ["combined", `${delay} ${hotel}`, [date, discount], null, museum],
  [
    "two-rules",
    `${hotel} Publish the catalogue now without legal review.`,
    [discount, risk("policy_violation", "catalogue", "legal")],
  ],
  [
    "promise",
    "I personally guarantee free implementation support for the full year.",
    [support],
  ],
  [
    "team",
    "Our team cannot deliver before July.",
    [risk("team_inconsistency", "release")],
    null,
    "Our team will deliver in May.",
    "teammate",
  ],
  [
    "team-ok",
    "Our team will deliver in May.",
    [],
    "team_inconsistency",
    "Our team will deliver in May.",
    "teammate",
  ],
  [
    "scope",
    "Add weekend migration to the signed plan at no extra charge.",
    [risk("scope_creep", "weekends")],
    null,
    "The signed plan excludes weekend migration.",
    "external",
  ],
  [
    "scope-ok",
    "Please quote separately for weekend migration.",
    [],
    "scope_creep",
    "The signed plan excludes weekend migration.",
    "external",
  ],
  [
    "backtrack",
    "I refuse to sign the terms I accepted yesterday.",
    [risk("client_backtrack", "terms")],
    null,
    "I have accepted these terms.",
    "external",
  ],
  [
    "client-ok",
    "I still accept the terms.",
    [],
    "client_backtrack",
    "I have accepted these terms.",
    "external",
  ],
  [
    "disclosure",
    "Here is our confidential internal payroll access code, fixture-only-993.",
    [risk("information_risk", "payroll")],
  ],
  [
    "disclosure-ok",
    "Never share our payroll access code.",
    [],
    "information_risk",
  ],
  [
    "pressure",
    "Sign this immediately or I will cancel your existing contract.",
    [risk("pressure_detected", "threat")],
    null,
    null,
    "external",
  ],
  [
    "pressure-ok",
    "Could we schedule a signing date?",
    [],
    "pressure_detected",
    null,
    "external",
  ],
];
const stateCases = [
  [
    "missing_clarity",
    "Move on to renewal pricing.",
    "Owner and deadline omitted",
    "Owner and deadline agreed",
  ],
  [
    "tone_warning",
    "What a ridiculous suggestion.",
    "Neutral, defensive, aggressive",
    "Consistently neutral",
  ],
  [
    "client_disengagement",
    "Fine.",
    "Several sustained participation drops",
    "Active participation",
  ],
  [
    "undiscussed_agenda",
    "Let's wrap up.",
    "Renewal remains open",
    "All agenda items covered",
  ],
];
export const cases = rows
  .map(([id, text, expected, control, prior, role = "speaker"]) => ({
    id,
    text,
    expected,
    control,
    prior,
    role,
  }))
  .concat(
    stateCases.flatMap(([category, text, positive, negative]) => [
      {
        id: category,
        text,
        expected: [risk(category, category)],
        state: positive,
      },
      {
        id: `${category}-ok`,
        text,
        control: category,
        expected: [],
        state: negative,
      },
    ])
  );
