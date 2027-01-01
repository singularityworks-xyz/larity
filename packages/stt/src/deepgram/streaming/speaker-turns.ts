import type { DeepgramWord, TranscriptAlternative } from "../types";
import { groupWords } from "../word-groups";

interface Turn {
  // Cue decisions use the processed audio boundary. Published speech uses word timing.
  confirmationEnd: number;
  duration: number;
  speaker: number;
  start: number;
  text: string;
  words?: DeepgramWord[];
}
export function speakerTurns(
  alternative: TranscriptAlternative,
  start: number,
  duration: number
): Turn[] {
  const { words, transcript } = alternative;
  const speaker = words?.[0]?.speaker ?? -1;
  if (!words?.some((w) => (w.speaker ?? -1) !== speaker)) {
    const first = words?.[0];
    const last = words?.at(-1);
    return [
      {
        words,
        text: transcript.trim(),
        speaker,
        start: first?.start ?? start,
        confirmationEnd: Math.max(start + duration, last?.end ?? 0),
        duration:
          first && last ? Math.max(0, last.end - first.start) : duration,
      },
    ];
  }
  return groupWords(words).map(({ text, speaker, start, end, words }) => ({
    words,
    text,
    speaker,
    start,
    duration: Math.max(0, end - start),
    confirmationEnd: end,
  }));
}
