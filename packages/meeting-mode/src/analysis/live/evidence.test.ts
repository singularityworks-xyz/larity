import { expect, test } from "bun:test";
import type { Commitment } from "../../commitment/types";
import type { Constraint } from "../../constraint/types";
import { activeConstraints, directCommitments } from "./evidence";
import { context } from "./live-decision.fixture";
import { LiveRevisions } from "./revisions";

test("a larger ledger preserves relevant unembedded commitments in the same budget", () => {
  const [turn] = context().recentUtterances;
  if (!turn) {
    throw new Error("Missing test turn");
  }
  const ledger = Array.from(
    { length: 4 },
    (_, i): Commitment => ({
      id: `c${i}`,
      statement: i === 0 ? "Atlas support excludes weekends." : `Promise ${i}.`,
      normalizedStatement: `Promise ${i}.`,
      speaker: turn.speaker,
      embedding: [],
      relatedCommitments: [],
      timestamp: i,
      status: "confirmed",
      topicId: "general",
      type: "general",
      utteranceId: `prior${i}`,
    })
  );
  const result = directCommitments(
    ledger,
    [],
    "Atlas support includes weekends."
  );
  expect(result.commitments.map((c) => c.id)).toEqual(["c0", "c3", "c2"]);
  expect(result.complete).toBe(false);
});

test("spoken constraints use their source time during retries", () => {
  const [base] = context().recentUtterances;
  if (!base) {
    throw new Error("Missing test turn");
  }
  const turn = { ...base, timestamp: 10, utteranceId: "trigger" };
  const rule = (id: string, timestamp?: number): Constraint => ({
    id,
    type: "policy",
    source: "meeting",
    topicIds: [],
    value: "Never share the draft.",
    confidence: 1,
    utteranceId: id,
    utteranceTimestamp: timestamp,
  });
  const constraints = [
    rule("known-past", 9),
    rule("future", 11),
    rule("unknown-legacy"),
    rule("trigger", 10),
  ];
  expect(
    activeConstraints(constraints, turn, [], new LiveRevisions()).map(
      (c) => c.id
    )
  ).toEqual(["known-past"]);
});
