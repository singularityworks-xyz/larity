import { expect, test } from "bun:test";
import type { Utterance } from "../../transcript/utterances/types";
import { ClaimIndex } from "./claim-index";
import { replaces } from "./revisions";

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

test("an in-turn amount repair cannot nominate another subject through the shared unit", () => {
  for (const [prior, other, tail] of [
    [
      "We can offer the hotel 15%.",
      "We can offer the library 15%.",
      "Sorry, I meant 5%.",
    ],
    ["Atlas costs $500.", "Nova costs $500.", "I meant $400."],
    [
      "Ship 75 units to Boston.",
      "Ship 75 units to Austin.",
      "Sorry, I meant 50 units.",
    ],
  ] as const) {
    const index = new ClaimIndex();
    index.remember(turn(1, prior));
    const different = turn(2, [other, tail].join(" "));
    expect(index.candidates(different)).toEqual([]);
    expect(index.restoreTarget("1", 0, different)).toBeUndefined();
    const same = turn(3, [prior, tail].join(" "));
    expect(index.candidates(same).map((c) => c.text)).toEqual([prior]);
    expect(index.restoreTarget("1", 0, same)?.text).toBe(prior);
  }
});

test("a replacement value already used elsewhere must not outrank the named subject", () => {
  const index = new ClaimIndex();
  index.remember(turn(1, "We can offer the hotel 15%."));
  index.remember(turn(2, "We can offer the library 15%. Sorry, I meant 5%."));
  const named = turn(3, "Correction, I meant 5% for the hotel.");
  expect(index.candidates(named).map((c) => c.utteranceId)).toEqual(["1"]);
  expect(index.candidates(turn(4, "Correction, I meant 5%."))).toEqual([]);
});

test("separate punctuation on repair markers cannot move a correction to another claim", () => {
  const index = new ClaimIndex();
  index.remember(turn(1, "We can offer a hotel 15%."));
  for (const marker of [
    "Sorry.",
    "Sorry!",
    "Sorry,",
    "Actually.",
    "Sorry. Actually,",
    "Correction:",
  ]) {
    const different = turn(
      2,
      `We can offer the library 15%. ${marker} I meant 5%.`
    );
    expect(index.candidates(different), marker).toEqual([]);
    expect(index.restoreTarget("1", 0, different), marker).toBeUndefined();
    expect(
      index
        .candidates(turn(3, `${marker} I meant 5% for the hotel.`))
        .map((c) => c.utteranceId),
      marker
    ).toEqual(["1"]);
  }
});

test("an amount repair does not need the words I meant to stay local", () => {
  for (const marker of [
    "Actually,",
    "Sorry,",
    "Correction:",
    "Make that",
    "No, wait,",
  ]) {
    const index = new ClaimIndex();
    index.remember(turn(1, "Offer the hospital 18%."));
    const revision = turn(2, `Offer the college 18%. ${marker} 8%.`);
    expect(index.candidates(revision), marker).toEqual([]);
    expect(index.restoreTarget("1", 0, revision), marker).toBeUndefined();
    expect(
      index
        .candidates(turn(3, `${marker} 8% for the hospital.`))
        .map((t) => t.utteranceId),
      marker
    ).toEqual(["1"]);
  }
});

test("a lead-in hesitation cannot mask a later local repair", () => {
  const index = new ClaimIndex();
  index.remember(turn(1, "Offer the hotel 15%."));
  expect(
    index.candidates(
      turn(2, "Actually, offer the library 15%. Sorry. I meant 5%.")
    )
  ).toEqual([]);
});

test("a disputed identity cannot authorize a percentage withdrawal even with a retained account", () => {
  for (const which of ["original", "edit", "reassigned"]) {
    const prior = turn(1, "Give Atlas an 18% discount.");
    const edit = turn(4000, "Correction, offer Atlas a 5% discount.");
    const index = new ClaimIndex((s) =>
      which === "reassigned" ? { ...s, nameDisputed: true } : s
    );
    if (which === "original") {
      prior.speaker.nameDisputed = true;
    }
    if (which === "edit") {
      edit.speaker.nameDisputed = true;
    }
    index.remember(prior);
    if (which !== "reassigned") {
      expect(replaces(edit, prior)).toBe(false);
    }
    expect(index.candidates(edit)).toEqual([]);
    expect(index.restoreTarget("1", 0, edit)).toBeUndefined();
  }
});

test("a local voice slot and an account with the same spelling are distinct correction owners", () => {
  const prior = turn(1, "We agreed to the Atlas discount of 18%.");
  prior.speaker = {
    ...prior.speaker,
    type: "EXTERNAL",
    speakerId: "ada",
    userId: undefined,
  };
  const edit = turn(4000, "Correction, the Atlas discount is 5%.");
  edit.speaker = { ...edit.speaker, type: "EXTERNAL", speakerId: "another" };
  const index = new ClaimIndex();
  index.remember(prior);
  expect(index.candidates(edit)).toEqual([]);
  expect(index.restoreTarget("1", 0, edit)).toBeUndefined();
  edit.speaker = { ...prior.speaker };
  expect(index.candidates(edit)).toHaveLength(1);
  expect(index.restoreTarget("1", 0, edit)?.text).toBe(prior.text);
});

test("recovery cannot restore a losing or tied project address", () => {
  const index = new ClaimIndex();
  index.remember(turn(1, "Offer the hotel 15%."));
  index.remember(turn(2, "Offer the library 15%."));
  const edit = turn(3, "Correction, I meant 5% for the library.");
  expect(index.candidates(edit).map((r) => r.utteranceId)).toEqual(["2"]);
  expect(index.restoreTarget("1", 0, edit)).toBeUndefined();
  expect(index.restoreTarget("2", 0, edit)?.text).toBe(
    "Offer the library 15%."
  );
  const ambiguous = turn(4, "Correction, I meant 5%.");
  expect(index.candidates(ambiguous)).toEqual([]);
  for (const id of ["1", "2"]) {
    expect(index.restoreTarget(id, 0, ambiguous)).toBeUndefined();
  }
});

test("a lone matching unit cannot override an explicit destination for the replacement amount", () => {
  for (const [original, replacement, other, same] of [
    [
      "Give the North hotel 18% off.",
      "I meant 5% for",
      "the South hotel",
      "the North hotel",
    ],
    ["The Atlas renewal costs $500.", "Make that $400 for", "Orion", "Atlas"],
    [
      "Ship 80 units to Austin.",
      "Correction, 40 units for",
      "Boston",
      "Austin",
    ],
  ] as const) {
    const prior = turn(1, original);
    const index = new ClaimIndex();
    index.remember(prior);
    const wrong = turn(4000, `${replacement} ${other}.`);
    const right = turn(4000, `${replacement} ${same}.`);
    expect(index.candidates(wrong)).toEqual([]);
    expect(index.restoreTarget("1", 0, wrong)).toBeUndefined();
    expect(replaces(wrong, prior)).toBe(false);
    expect(index.candidates(right)).toHaveLength(1);
    if (original.includes("%")) {
      expect(replaces(right, prior)).toBe(true);
    }
  }
});

test("a follow-up question does not hide a preceding explicit correction", () => {
  const index = new ClaimIndex();
  const offer = "We can offer the hotel 15%.";
  index.remember(turn(1, offer));
  for (const text of [
    "Correction. I meant 5% for the hotel. Is that clear?",
    "The hotel discount is 5%, not 15%.",
  ]) {
    expect(index.candidates(turn(2, text)).map((item) => item.text)).toEqual([
      offer,
    ]);
  }
  expect(index.candidates(turn(3, "Did you mean 5%, not 15%?"))).toEqual([]);
});
