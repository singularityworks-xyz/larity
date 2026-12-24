import type { SttResult } from "@larity/stt";
import type { SpeakerIdentity, Utterance } from "./types";

const openClause =
  /(?:[,;:]|\b(?:and|but|unless|because|until|the|to|for|by|aur|lekin))$/iu;
const promiseFragment =
  /\b(?:commit|promise|deliver|delivering|guarantee|ship|shipping)\b/iu;
const amount = /(?:%|\bper\s*cent\b|[$₹€£]\s*\d)/iu;
export const repair =
  /^(?:sorry\b|actually\b|correction\b|i mean(?:t)?\b|no[, ]+wait\b|mera matlab\b|मेरा मतलब)/iu;
const terminal = /[.!?।]$/u;
export const maxWindowMs = 8000;

export function endpointWindow(text: string, words: number, preview = false) {
  const raw = text.trim();
  if (repair.test(raw) && terminal.test(raw)) {
    return 0;
  }
  if (openClause.test(raw)) {
    return 1600;
  }
  if (words <= 12 && amount.test(raw)) {
    return preview ? 1700 : 1350;
  }
  if (terminal.test(raw)) {
    return 0;
  }
  return promiseFragment.test(raw) ? 1650 : 650;
}

export function continuesPending(
  turn: Utterance,
  result: SttResult,
  speaker?: SpeakerIdentity
) {
  if (
    turn.channel !== result.channel ||
    result.diarizationIndex < 0 ||
    !sameSource(turn, result.diarizationIndex, speaker)
  ) {
    return false;
  }
  const gap = result.start - turn.startOffset - turn.duration;
  if (gap < -0.25 || gap > 1.5) {
    return false;
  }
  return (
    repair.test(result.transcript.trim()) ||
    openClause.test(turn.text.replace(terminal, ""))
  );
}

function sameSource(turn: Utterance, index: number, speaker?: SpeakerIdentity) {
  if (speaker?.userId && turn.speaker.userId) {
    return (
      speaker.userId === turn.speaker.userId &&
      speaker.type === turn.speaker.type &&
      speaker.confidence > 0 &&
      turn.speaker.confidence > 0
    );
  }
  return turn.speaker.diarizationIndices.includes(index);
}
