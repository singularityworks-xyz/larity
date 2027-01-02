import type { SpeechEvidence, SpeechPart, SpeechWord } from "../../types";
import type { DeepgramWord } from "../types";
import type { SampleClock } from "./sample-clock";

function wordEvidence(
  word: DeepgramWord,
  clock: SampleClock
): SpeechWord | null {
  const formatted = word.punctuated_word || word.word;
  if (
    !word.word ||
    typeof word.word !== "string" ||
    typeof formatted !== "string" ||
    word.word.length > 256 ||
    formatted.length > 256 ||
    !Number.isFinite(word.start) ||
    !Number.isFinite(word.end) ||
    word.start < 0 ||
    word.end < word.start
  ) {
    return null;
  }
  const confidence =
    Number.isFinite(word.confidence) &&
    word.confidence >= 0 &&
    word.confidence <= 1
      ? word.confidence
      : null;
  const startSample = Math.round(clock.seconds(word.start) * 16_000);
  const endSample = Math.round(clock.seconds(word.end, true) * 16_000);
  if (
    !(Number.isSafeInteger(startSample) && Number.isSafeInteger(endSample)) ||
    endSample <= startSample
  ) {
    return null;
  }
  return {
    raw: word.word,
    formatted,
    confidence,
    speaker: word.speaker ?? null,
    startSample,
    endSample,
  };
}

// Bound metadata even when the provider never sends a speech endpoint.
export class SpeechEvidenceBuffer {
  private readonly parts: SpeechPart[] = [];
  private remaining = 256;
  private complete = true;

  append(text: string, words: DeepgramWord[] | undefined, clock: SampleClock) {
    if (this.parts.length >= 32 || text.length > 4096 || !this.remaining) {
      this.complete = false;
      this.remaining = 0;
      return;
    }
    const captured: SpeechWord[] = [];
    if (!words?.length) {
      this.complete = false;
    }
    for (const word of words ?? []) {
      if (!this.remaining) {
        this.complete = false;
        break;
      }
      this.remaining--;
      const source = wordEvidence(word, clock);
      if (!source || source.confidence === null) {
        this.complete = false;
      }
      if (source) {
        captured.push(source);
      }
    }
    this.parts.push({ text, words: captured });
  }
  snapshot(): SpeechEvidence {
    return {
      parts: this.parts,
      complete: this.complete && this.parts.length > 0,
    };
  }
}
