import type { DeepgramWord } from "./types";

interface Group {
  end: number;
  speaker: number;
  start: number;
  text: string;
  words: DeepgramWord[];
}

export function groupWords(words: DeepgramWord[]): Group[] {
  const groups: Group[] = [];
  for (const word of words) {
    const last = groups.at(-1);
    const speaker = word.speaker ?? -1;
    const text = word.punctuated_word || word.word;
    if (last?.speaker === speaker) {
      last.text += ` ${text}`;
      last.end = Math.max(last.end, word.end);
      last.words.push(word);
    } else {
      groups.push({
        text,
        speaker,
        start: word.start,
        end: word.end,
        words: [word],
      });
    }
  }
  return groups;
}
