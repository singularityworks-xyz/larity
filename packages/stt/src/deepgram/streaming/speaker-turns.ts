import type { TranscriptAlternative } from "../types";
import { groupWords } from "../word-groups";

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
  if (!words?.some((w) => (w.speaker ?? -1) !== speaker)) {
    return [{ text: transcript.trim(), speaker, start, duration }];
  }
  return groupWords(words).map(({ text, speaker, start, end }) => ({
    text,
    speaker,
    start,
    duration: Math.max(0, end - start),
  }));
}
