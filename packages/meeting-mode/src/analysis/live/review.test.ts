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

test("reassignment removes old private review access without granting it to the new speaker", () => {
  const remote = {
    ...row,
    channel: 1,
    speaker: { ...speaker, diarizationIndices: [1000, 1001] },
  };
  for (const checkpoint of [
    remote.analysis,
    {
      ...remote.analysis,
      state: "unresolved",
      reason: "closed_withdrawal",
      outcome: { ...remote.analysis.outcome, withdrawalPending: true },
    },
  ]) {
    const rows = [{ ...remote, analysis: checkpoint }];
    const ids = (viewer: string, mappings: unknown) =>
      reviewFindings(rows, viewer, mappings).findings.map((f) => f.id);
    expect(ids("ada", null)).toEqual(["a", "b", "c"]);
    expect(ids("ada", { 1000: { speaker } })).toEqual(["a", "b", "c"]);
    for (const slot of [
      { speaker: { type: "EXTERNAL" } },
      { speaker: { ...speaker, userId: "eve" } },
      "contact",
    ]) {
      const mappings = { 1000: { speaker }, 1001: slot };
      expect(ids("ada", mappings)).toEqual(["a", "c"]);
      expect(ids("eve", mappings)).toEqual(["a", "c"]);
    }
  }
});

test("a later voice reassignment never resurrects an already withdrawn warning", () => {
  const original = {
    ...row,
    channel: 1,
    speaker: { ...speaker, diarizationIndices: [1000] },
  };
  const correction = {
    ...correct,
    channel: 1,
    speaker: { ...speaker, diarizationIndices: [1001] },
  };
  const mappings = { spk_1001: "contact" };
  const review = reviewFindings([original, correction], "ada", mappings);
  expect(review.findings.map((f) => f.id)).toEqual(["b", "c"]);
  expect(reviewFindings([row], "ada", mappings)).toEqual(
    reviewFindings([row], "ada")
  );
});

test("only the latest authorized issue appears in review, including after its correction or live delivery", () => {
  function version(id: string, at: number, target = "ada", delivered = false) {
    const record = {
      ...finding(id, 0, "self_contradiction", target),
      issue: { id: "issue_123456781234567812345678", at, claim: 0 },
    };
    return {
      ...row,
      turnId: id,
      offsetSamples: BigInt(at),
      analysis: {
        ...row.analysis,
        outcome: delivered ? { delivered: [record] } : { findings: [record] },
      },
    };
  }
  const first = version("first", 10);
  const last = version("a", 20);
  const wrong = version("foreign", 30, "ben");
  expect(
    reviewFindings([last, first, wrong], "ada").findings.map((f) => f.id)
  ).toEqual(["a"]);
  expect(reviewFindings([first, last, correct], "ada").findings).toHaveLength(
    0
  );
  expect(
    reviewFindings([first, version("a", 20, "ada", true)], "ada").findings
  ).toHaveLength(0);
  expect(reviewFindings([first, last, wrong], "ben").findings).toHaveLength(0);
});

test("changed canonical ownership revokes coaching without reversing historical corrections", () => {
  const changed = { ...row, sourceRevoked: true };
  expect(
    reviewFindings([changed, correct], "ada").findings.map((f) => f.id)
  ).toEqual(["c"]);
  expect(reviewFindings([changed], "ada").findings.map((f) => f.id)).toEqual([
    "a",
    "c",
  ]);
});

test("disputed attribution with a retained account cannot authorize private review or erase a shared finding", () => {
  const disputed = { ...speaker, nameDisputed: true };
  expect(
    reviewFindings([{ ...row, speaker: disputed }], "ada").findings.map(
      (f) => f.id
    )
  ).toEqual(["a", "c"]);
  expect(
    reviewFindings(
      [row, { ...correct, speaker: disputed }],
      "peer"
    ).findings.map((f) => f.id)
  ).toEqual(["a", "c"]);
});
