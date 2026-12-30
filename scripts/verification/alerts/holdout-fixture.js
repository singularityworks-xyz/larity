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
  const rooms = Array.from({ length: 6 }, (_, index) => {
    const room = meeting(501 + index);
    const critical = index >= 2;
    room.partition = critical ? "challenge" : "representative";
    room.durationMs = 3_600_000;
    const [sample] = room.samples;
    room.samples = Array.from({ length: 96 }, (_, i) => {
      const fields = {
        turnId: String(i),
        critical,
        severity: critical ? "critical" : "high",
        speechEndMs: 3000 + i * 30_000,
        usefulUntilMs: 4900 + i * 30_000,
      };
      return {
        ...sample,
        id: String(i),
        expected: [{ ...sample.expected[0], ...fields }],
        renders: [
          {
            ...sample.renders[0],
            ...fields,
            id: String(i),
            renderedMs: 3800 + i * 30_000,
          },
        ],
      };
    });
    return room;
  });
  return [development, ...rooms];
}
