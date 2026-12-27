import { expect, test } from "bun:test";
import { applyClaimRevisions } from "./revisions";

const edit = {
  utteranceId: "live:1",
  channel: 0,
  startOffset: 3,
  duration: 5,
  original: "We promise Atlas by Friday. Give the hotel an 18% discount.",
  remaining: "We promise Atlas by Friday.",
  replacementId: "live:102",
  replacement: "Correction, I meant 8% for the hotel.",
};
const segment = (timestamp: number, text: string, channel = 0) => ({
  timestamp,
  duration: 2,
  channel,
  text,
  id: String(timestamp),
  speaker: channel ? "B" : "A",
});
test("projects revised terms across batch boundaries while retaining exact raw evidence", () => {
  const raw = [
    segment(2.5, "Okay. We promise Atlas by Friday."),
    segment(3, edit.original, 1),
    segment(5, "Give the hotel an 18 percent discount. Let's move on."),
    segment(900, edit.original),
    segment(1500, edit.replacement),
  ];
  const projected = applyClaimRevisions(raw, [edit]);
  expect(projected.unmatched).toEqual([]);
  expect(projected.utterances.map((u) => u.text)).toEqual([
    "Okay. We promise Atlas by Friday.",
    edit.original,
    "Let's move on.",
    edit.original,
    edit.replacement,
  ]);
  expect(raw[2]?.text).toContain("18 percent");
});
test("unmatched, ambiguous or cross-speaker edits never remove other claims", () => {
  const first = segment(3, "We promise Atlas by Friday.");
  const second = {
    ...segment(5, "Give the hotel an 18% discount."),
    speaker: "C",
  };
  for (const raw of [
    [first, second],
    [segment(3, edit.original), segment(5, edit.original)],
    [segment(400, edit.original)],
  ]) {
    const result = applyClaimRevisions(raw, [edit]);
    expect(result.utterances).toEqual(raw);
    expect(result.unmatched).toEqual([edit]);
  }
});
test("preserves unrelated text in a batch segment and handles a second correction", () => {
  const first = segment(4, `Ready? ${edit.original} Next.`);
  const second = segment(1500, edit.replacement);
  const third = segment(1504, "I retract the offer for the hotel.");
  const result = applyClaimRevisions(
    [first, second, third],
    [
      edit,
      {
        ...edit,
        startOffset: 1500,
        original: edit.replacement,
        remaining: "",
        replacement: third.text,
      },
    ]
  );
  expect(result.utterances.map((u) => u.text)).toEqual([
    "Ready? We promise Atlas by Friday. Next.",
    third.text,
  ]);
});
