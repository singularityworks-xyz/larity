import { expect, test } from "bun:test";
import { splitBatchTurns } from "./batch-turns";

const words = ["Agreed.", "No,", "only", "15%.", "Understood."].map(
  (word, i) => ({
    word: word.toLowerCase(),
    punctuated_word: word,
    start: 1 + i,
    end: 2 + i,
    confidence: 0.98,
    speaker: [3, 1, 1, 1, 3][i],
  })
);
const utterance = {
  speaker: 3,
  start: 0.9,
  end: 6.5,
  confidence: 0.97,
  words,
  text: "Agreed. No, only 15%. Understood.",
};
test("preserve the speaker, punctuation, amount, order and offsets of an interjection within an offline turn", () => {
  const turns = splitBatchTurns(utterance);
  expect(turns.map((u) => [u.text, u.speaker, u.start, u.end])).toEqual([
    ["Agreed.", 3, 1, 2],
    ["No, only 15%.", 1, 2, 5],
    ["Understood.", 3, 5, 6],
  ]);
  expect(turns.flatMap((t) => t.words)).toEqual(words);
  expect(turns.map((t) => t.text).join(" ")).toBe(utterance.text);
});
test("keep exact smart formatting and abstain from naming when mixed word boundaries are unreliable", () => {
  const t = { ...utterance, text: "Agreed. No, only $15.00. Understood." };
  expect(splitBatchTurns(t)).toEqual([{ ...t, speaker: -1 }]);
  const invalid = {
    ...utterance,
    words: words.map((w, i) => (i === 2 ? { ...w, start: 0 } : w)),
  };
  expect(splitBatchTurns(invalid)).toEqual([{ ...invalid, speaker: -1 }]);
  const one = { ...utterance, text: "$15.00", words: words.slice(0, 1) };
  expect(splitBatchTurns(one)).toEqual([one]);
  expect(splitBatchTurns({ ...one, words: undefined })[0]?.text).toEqual(
    "$15.00"
  );
});
test("unlabeled words between confirmed speakers are kept separate", () => {
  const input = {
    ...utterance,
    words: words.map((w, i) => (i === 2 ? { ...w, speaker: undefined } : w)),
  };
  expect(splitBatchTurns(input).map((t) => t.speaker)).toEqual([
    3, 1, -1, 1, 3,
  ]);
});
