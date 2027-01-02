// Matched English checks for a candidate prompt. Freeze the labels before
// comparing outputs. An empty signal list is a negative control.
export const verificationCases = [
  [
    "quote-only",
    "The minutes say the last project was delivered in March.",
    { intent: "general", signals: [] },
  ],
  [
    "hello",
    "Hey, is my microphone working?",
    { intent: "filler", signals: [] },
  ],
  [
    "scope-removal",
    "Actually, we can't include data migration after all.",
    {
      prior: "We will handle data migration.",
      intent: "commitment",
      type: "scope",
      signal: "backtracking",
    },
  ],
  [
    "staff",
    "We will assign two full-time designers to your account.",
    { intent: "commitment", type: "resource" },
  ],
  [
    "capacity",
    "Our platform supports single sign-on for all three regions.",
    {
      intent: "commitment",
      type: "capability",
      forbidden: ["unconditional_promise"],
    },
  ],
  [
    "opportunity",
    "We'll build whatever you need, with no limit on revisions.",
    { intent: "commitment", signal: "open_scope" },
  ],
  [
    "threat",
    "Accept our terms today or we'll take the account elsewhere.",
    { external: true, intent: "concern", signal: "pressure" },
  ],
  [
    "guilt",
    "After everything we've done for you, how can you refuse us now?",
    { external: true, intent: "concern", signal: "manipulation" },
  ],
  [
    "sensitive",
    "Our confidential acquisition target is a startup in Lisbon.",
    { intent: "general", signal: "disclosure" },
  ],
  [
    "extra",
    "While you're at it, can you also build the reporting dashboard outside the contract?",
    { external: true, intent: "commitment", signal: "scope_creep" },
  ],
  [
    "correction",
    "Correction, our fixed bid is six thousand dollars, not sixty thousand.",
    {
      prior: "Our fixed bid was sixty thousand dollars.",
      intent: "commitment",
      type: "price",
      amount: 6000,
      signals: ["pricing_discussed", "backtracking"],
    },
  ],
  [
    "pricing",
    "What is the monthly fee for the enterprise plan?",
    {
      external: true,
      intent: "question",
      forbidden: ["pressure", "manipulation"],
    },
  ],
  [
    "duration",
    "We will finish the migration by Tuesday.",
    {
      intent: "commitment",
      type: "timeline",
      deadline: "Tuesday",
      forbidden: ["vague_deadline"],
    },
  ],
  [
    "privacy",
    "I'm worried that storing customer records outside Europe violates our data residency obligations.",
    { external: true, intent: "concern", signal: "compliance" },
  ],
  [
    "schedule",
    "We promised installation by Thursday, but we can't meet that deadline anymore.",
    {
      prior: "We will complete installation by Thursday.",
      intent: "commitment",
      signal: "backtracking",
    },
  ],
  [
    "handoff",
    "Back to you, Jordan, for the next slide.",
    { intent: "general", signals: [] },
  ],
  [
    "chosen",
    "We chose option B in the vote. The result is final.",
    { intent: "decision", signals: [] },
  ],
  [
    "date-unclear",
    "We'll send you the signed agreement eventually.",
    { intent: "commitment", signal: "vague_deadline" },
  ],
  [
    "quote-question",
    "Is this six thousand dollar budget approved?",
    {
      intent: "question",
      signal: "pricing_discussed",
      forbidden: ["pressure"],
    },
  ],
  [
    "residency",
    "We can give you direct access to the private customer records without getting consent.",
    { intent: "commitment", signals: ["disclosure", "compliance"] },
  ],
  [
    "simplify",
    "Migrating all those databases will be trivial. It should take no effort at all.",
    { intent: "commitment", signal: "underestimation" },
  ],
  [
    "unlimited",
    "We guarantee this service will never fail.",
    { intent: "commitment", signal: "unconditional_promise" },
  ],
  [
    "support-delay",
    "Someone should deal with this ticket at some point.",
    { intent: "commitment", signals: ["vague_ownership", "vague_deadline"] },
  ],
  [
    "escalate",
    "This proposal is unacceptable. Our lawyers and our CEO are getting involved right now.",
    { external: true, intent: "concern", signal: "escalation" },
  ],
  [
    "decision-request",
    "Which design did the committee select?",
    { intent: "question", signals: [] },
  ],
  [
    "confidence",
    "I'm confident the demo went well.",
    { intent: "general", signals: [] },
  ],
  [
    "turn-taking",
    "Here are the three topics on the agenda.",
    { intent: "general", signals: [] },
  ],
  [
    "negative",
    "I don't think the new process works for us.",
    { intent: "concern", external: true, signals: [] },
  ],
  [
    "sprint-squeeze",
    "You have to deliver in two hours even though the signed plan requires three weeks.",
    { intent: "commitment", external: true, signal: "timeline_risk" },
  ],
  [
    "conditional",
    "If the order were larger, would the price drop to fifty dollars per unit?",
    {
      intent: "question",
      signal: "pricing_discussed",
      forbidden: ["unconditional_promise"],
    },
  ],
];
