import type { SttResult } from "@larity/stt";
import type { Utterance } from "./types";

const openClause =
  /(?:[,;:]|\b(?:and|but|unless|because|until|the|to|for|by|aur|lekin))$/iu;
const promiseFragment =
  /\b(?:commit|promise|deliver|delivering|guarantee|ship|shipping)\b/iu;
const amount = /(?:%|\bper\s*cent\b|[$₹€£]\s*\d)/iu;
export const repair =
  /^(?:sorry\b|actually\b|correction\b|i mean(?:t)?\b|no[, ]+wait\b|mera matlab\b|मेरा मतलब)/iu;
// A provider can finalize the cue separately from the corrected value.
const unfinishedRepair =
  /(?:^|[.,;:!।]\s+)(?:sorry(?:,? i mean(?:t)?)?|actually|correction|i mean(?:t)?|no[, ]+wait|mera matlab|मेरा मतलब)[.!।]?$/iu;
const terminal = /[.!?।]$/u;
export const maxWindowMs = 8000;

export function endpointWindow(text: string, words: number) {
  const raw = text.trim();
  if (unfinishedRepair.test(raw) || openClause.test(raw)) {
    return 1600;
  }
  if (repair.test(raw) && terminal.test(raw)) {
    return 0;
  }
  if (words <= 12 && amount.test(raw)) {
    return 1350;
  }
  if (terminal.test(raw)) {
    return 0;
  }
  return promiseFragment.test(raw) ? 1650 : 650;
}

// All unassigned system voices share one fallback. Unlike an authenticated
// host microphone, it cannot establish continuity across provider endpoints.
export function unassignedRemote(turn: Utterance) {
  return turn.speaker.diarizationIndices.includes(1999);
}

export function continuesPending(turn: Utterance, result: SttResult) {
  if (
    turn.channel !== result.channel ||
    unassignedRemote(turn) ||
    result.diarizationIndex < 0 ||
    !turn.speaker.diarizationIndices.includes(result.diarizationIndex)
  ) {
    return false;
  }
  const gap = result.start - turn.startOffset - turn.duration;
  if (gap < -0.25 || gap > 1.5) {
    return false;
  }
  return (
    repair.test(result.transcript.trim()) ||
    unfinishedRepair.test(turn.text) ||
    openClause.test(turn.text.replace(terminal, ""))
  );
}
