import { expect, test } from "bun:test";
import type { Utterance } from "../../transcript/utterances/types";
import { ClaimIndex } from "./claim-index";

function turn(timestamp: number, text: string): Utterance {
  return {
    channel: 0,
    sessionId: "s",
    utteranceId: String(timestamp),
    speaker: {
      type: "TEAM",
      userId: "ada",
      speakerId: "A",
      name: "Ada",
      confidence: 1,
      isCurrentUser: true,
      diarizationIndices: [0],
    },
    timestamp,
    text,
    wordCount: 8,
    startOffset: 0,
    duration: 1,
    mergedCount: 1,
    confidenceScore: 1,
  };
}
test("retrieves the right promise after 25 minutes without guessing on ties", () => {
  const index = new ClaimIndex();
  const atlas = turn(1, "We guarantee Friday delivery for Atlas.");
  index.remember(atlas);
  index.remember(turn(1000, "We guarantee Friday delivery for Sol."));
  for (let i = 2; i < 1500; i++) {
    index.remember(turn(i * 1000, `Report number ${i} is green.`));
  }
  const fix = turn(
    1_500_000,
    "Correction: Friday delivery for Atlas is an estimate, not a guarantee."
  );
  const [claim] = index.candidates(fix);
  expect(claim?.utteranceId).toBe("1");
  expect(
    index.candidates(
      turn(1_500_000, "Correction: Friday delivery is an estimate.")
    )
  ).toEqual([]);
  for (const t of [
    { ...fix, channel: 1 },
    { ...fix, sessionId: "b" },
    { ...fix, speaker: { ...fix.speaker, userId: "eli" } },
    { ...fix, speaker: { ...fix.speaker, confidence: 0 } },
    { ...fix, text: "When is Friday delivery for Atlas?" },
  ]) {
    expect(index.candidates(t)).toEqual([]);
  }
  if (!claim) {
    throw new Error("missing Atlas");
  }
  expect(index.retire(claim)).toBe(true);
  expect(index.retire(claim)).toBe(false);
  expect(index.activeText("1", atlas.text)).toBe("");
  index.close();
  expect(index.candidates(fix)).toEqual([]);
});
test("supports explicit changes to dates, amounts, quantities, scope and verbal commitments", () => {
  for (const [original, repair] of [
    ["Ship the Atlas boxes by Friday.", "I meant Monday for the Atlas boxes."],
    ["The Atlas fee is $5000.", "Correction, the Atlas fee is $500."],
    ["We will supply 800 units.", "Sorry, I meant 80 units."],
    [
      "Atlas includes all weekend support.",
      "I retract the weekend support for Atlas.",
    ],
    [
      "I guarantee the Atlas migration.",
      "To clarify, Atlas migration is an estimate, not a promise.",
    ],
    ["Give a discount of 18%.", "I meant 8%."],
  ] as const) {
    const index = new ClaimIndex();
    index.remember(turn(1, original));
    expect(index.candidates(turn(25_000, repair)).map((c) => c.text)).toEqual([
      original,
    ]);
  }
});
