import type { TranscriptAlternative } from "../types";

interface Turn {
  duration: number;
  speaker: number;
  start: number;
  text: string;
}
export function speakerTurns(
  alternative: TranscriptAlternative,
  start: number,
  duration: number
): Turn[] {
  const { words, transcript } = alternative;
  const speaker = words?.[0]?.speaker ?? -1;
  if (!words?.some((w) => w.speaker !== undefined && w.speaker !== speaker)) {
    return [{ text: transcript.trim(), speaker, start, duration }];
  }
  const turns: Turn[] = [];
  for (const word of words) {
    const last = turns.at(-1);
    const id = word.speaker ?? last?.speaker ?? -1;
    const text = word.punctuated_word ?? word.word;
    if (last?.speaker === id) {
      last.text += ` ${text}`;
      last.duration = Math.max(last.duration, word.end - last.start);
    } else {
      turns.push({
        text,
        speaker: id,
        start: word.start,
        duration: Math.max(0, word.end - word.start),
      });
    }
  }
  return turns;
}
