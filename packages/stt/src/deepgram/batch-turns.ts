import type { BatchUtterance } from "./batch";
import { groupWords } from "./word-groups";

const whitespace = /\s+/gu;
const compact = (value: string) => value.trim().replace(whitespace, " ");

// A smart-formatted amount or date may span several words. Only split
// where the words reconstruct the entire transcript without substitutions.
export function splitBatchTurns(input: BatchUtterance): BatchUtterance[] {
  const words = input.words;
  if (!words?.length) {
    return [input];
  }
  const groups = groupWords(words);
  if (groups.length === 1) {
    const voice = groups[0]?.speaker;
    return voice !== undefined && voice >= 0 && voice !== input.speaker
      ? [{ ...input, speaker: voice }]
      : [input];
  }
  const monotone = words.every(
    (word, index) =>
      word.end > word.start && word.start >= (words[index - 1]?.start ?? 0)
  );
  if (
    !monotone ||
    compact(groups.map((t) => t.text).join(" ")) !== compact(input.text)
  ) {
    return [{ ...input, speaker: -1 }];
  }
  return groups.map((group) => ({ ...group, confidence: input.confidence }));
}
