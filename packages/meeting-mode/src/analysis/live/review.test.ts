import { expect, test } from "bun:test";
import { reviewFindings } from "./review";

function finding(
  id: string,
  index: number,
  category: string,
  targetUserId?: string
) {
  return {
    id,
    claimIndex: index,
    category,
    targetUserId,
    description: `${category} sample`,
  };
}
const speaker = { userId: "ada", type: "TEAM", confidence: 1 };
const row = {
  turnId: "a",
  channel: 0,
  offsetSamples: 16000n,
  speaker,
  analysis: {
    state: "recovered",
    version: 1,
    attempt: 2,
    outcome: {
      findings: [
        finding("a", 0, "policy_violation"),
        finding("b", 1, "risky_commitment", "ada"),
        finding("c", 2, "information_risk"),
        finding("d", 3, "tone_warning"),
        finding("e", 4, "self_contradiction", "wrong"),
        finding("f", 5, "policy_violation", "wrong"),
      ],
    },
  },
};
const correct = {
  ...row,
  turnId: "b",
  offsetSamples: 32_000n,
  analysis: {
    version: 1,
    attempt: 1,
    state: "complete",
    outcome: {
      corrections: [
        { utteranceId: "a", claimIndex: 0 },
        { utteranceId: "a", claimIndex: 2 },
      ],
    },
  },
};

test("review suppresses resolved claims and duplicate IDs, protects coaching and preserves disclosures", () => {
  const rows = [row, correct, row];
  expect(reviewFindings(rows, "ada")).toEqual({
    incomplete: false,
    findings: [
      {
        id: "b",
        personal: true,
        timestamp: 1,
        description: "risky_commitment sample",
      },
      {
        id: "c",
        personal: false,
        timestamp: 1,
        description: "information_risk sample",
      },
    ],
  });
  const team = reviewFindings(rows, "teammate");
  expect(team.findings.map((f) => f.id)).toEqual(["c"]);
  expect(JSON.stringify(team)).not.toContain("ada");
  expect(reviewFindings(rows, "wrong")).toEqual(team);
});
test("unknown formats, unfinished analysis and wrong-speaker revisions cannot silently erase evidence", () => {
  for (const edit of [
    { channel: 1 },
    { speaker: { ...speaker, userId: "eve" } },
    { offsetSamples: 1n },
  ]) {
    const data = reviewFindings(
      [
        row,
        { ...correct, ...edit },
        { ...row, analysis: null },
        { ...row, analysis: { version: 2 } },
      ],
      "teammate"
    );
    expect(data.incomplete).toBe(true);
    expect(data.findings.map((f) => f.id)).toEqual(["a", "c"]);
  }
  expect(
    reviewFindings(
      [{ ...correct, analysis: { state: "pending", attempt: 0, version: 1 } }],
      "ada"
    )
  ).toEqual({ incomplete: true, findings: [] });
});
test("an unconfirmed withdrawal cannot suppress independently verified siblings or expose private feedback", () => {
  const stuck = {
    ...row,
    analysis: {
      ...row.analysis,
      state: "unresolved",
      reason: "closed_withdrawal",
      outcome: { ...row.analysis.outcome, withdrawalPending: true },
    },
  };
  const owner = reviewFindings([stuck], "ada");
  expect(owner.incomplete).toBe(true);
  expect(owner.findings.map((f) => f.id)).toEqual(["a", "b", "c"]);
  expect(reviewFindings([stuck], "peer").findings.map((f) => f.id)).toEqual([
    "a",
    "c",
  ]);
});
