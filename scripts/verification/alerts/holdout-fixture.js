import { alertPriority, personalCategory } from "@larity/contracts/alerts";
// Synthetic meetings for tests and disposable admission drills only.
export function meeting(i) {
  const session = `room-${i}`;
  const risk = {
    turnId: "t1",
    claim: "cap",
    category: "self_contradiction",
    recipient: "speaker",
    speechEndMs: 3000,
    critical: true,
    severity: "critical",
    evidenceId: "t0",
    usefulUntilMs: 4900,
  };
  return {
    session,
    source: `meeting-${i}`,
    digest: i.toString(16).padStart(64, "0"),
    organization: `org-${i}`,
    series: `series-${i}`,
    speakers: [`person-${i}`],
    scenario: `topic-${i}`,
    partition: "representative",
    durationMs: 60_000,
    reviewers: ["review-a", "review-b"],
    authorizedViewers: ["speaker", "teammate"],
    samples: [
      {
        id: "case",
        session,
        evaluations: 1,
        accounted: 1,
        expected: [risk],
        renders: [
          {
            ...risk,
            id: "a",
            session,
            reasonBox: {
              width: 180,
              height: 36,
              visibleWidth: 180,
              visibleHeight: 36,
            },
            renderedMs: 3800,
          },
        ],
        errors: [],
        charges: [0.001],
        withdrawals: [],
      },
    ],
  };
}

export function syntheticMeetings() {
  const development = {
    ...meeting(500),
    partition: "development",
    samples: [],
  };
  const rooms = Array.from({ length: 12 }, (_, index) => {
    const room = meeting(501 + index);
    const critical = index >= 8;
    room.partition = critical ? "challenge" : "representative";
    room.durationMs = 3_600_000;
    // Simulate reviewer metadata solely to exercise the admission validator.
    room.coverage = {
      language: "en",
      human: true,
      rolesVerified: true,
      conversation: ["sales", "negotiation", "support", "delivery", "internal"][
        index % 5
      ],
      accentGroups: [`test-group-${index % 2}`],
      tracks: index === 1 ? "native_separate" : "mixed",
      conditions: index === 2 ? ["noise", "overlap", "sustained"] : [],
    };
    const [sample] = room.samples;
    if (index === 7) {
      room.samples = [
        { ...sample, expected: [], renders: [], control: "refusal" },
      ];
      return room;
    }
    room.samples = Array.from({ length: critical ? 96 : 30 }, (_, i) =>
      syntheticSample(room, sample, i, critical)
    );
    return room;
  });
  const correction = rooms[8].samples[2];
  const voice = { speakerId: rooms[8].speakers[0], channel: 0 };
  const edit = {
    ...voice,
    turnId: "fix",
    id: "2",
    recipient: "speaker",
    speechEndMs: 68_000,
  };
  Object.assign(correction.expected[0], voice, { alertId: edit.id });
  Object.assign(correction.renders[0], voice, { turnEndMs: 63_200 });
  correction.evaluations++;
  correction.accounted++;
  correction.expectedWithdrawals = [edit];
  correction.withdrawals = [
    {
      ...edit,
      session: rooms[8].session,
      turnEndMs: 68_200,
      withdrawnMs: 68_500,
    },
  ];
  return [development, ...rooms];
}
function syntheticSample(room, sample, i, critical) {
  const category = critical
    ? (Object.keys(alertPriority)[i] ?? "self_contradiction")
    : "self_contradiction";
  const recipients = personalCategory(category)
    ? ["speaker"]
    : room.authorizedViewers;
  const fields = {
    turnId: String(i),
    category,
    critical,
    severity: critical ? "critical" : "high",
    speechEndMs: 3000 + i * 30_000,
    usefulUntilMs: 4900 + i * 30_000,
    ruleId: category === "policy_violation" ? "test-rule" : undefined,
  };
  return {
    ...sample,
    id: String(i),
    expected: recipients.map((recipient) => ({
      ...sample.expected[0],
      ...fields,
      recipient,
    })),
    renders: recipients.map((recipient) => ({
      ...sample.renders[0],
      ...fields,
      recipient,
      id: String(i),
      renderedMs: 3800 + i * 30_000,
    })),
  };
}
