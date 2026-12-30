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

export function endpointWindow(
  text: string,
  words: number,
  resumedPromise = false
) {
  const raw = text.trim();
  if (unfinishedRepair.test(raw) || openClause.test(raw)) {
    return 1600;
  }
  if (repair.test(raw) && terminal.test(raw)) {
    return 0;
  }
  if (resumedPromise || (words <= 12 && amount.test(raw))) {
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
  return (
    turn.speaker.speakerId === "spk_1999" ||
    turn.speaker.diarizationIndices.includes(1999)
  );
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

// Both transcript assembly and delayed analysis must stop at a change of
// ownership. A provider index can be reassigned while a fragment is held.
export function continuousVoice(previous: Utterance, current: Utterance) {
  const a = previous.speaker;
  const b = current.speaker;
  if (
    previous.channel !== current.channel ||
    a.nameDisputed ||
    b.nameDisputed ||
    !a.speakerId ||
    a.speakerId !== b.speakerId ||
    a.type !== b.type ||
    a.userId !== b.userId ||
    a.isCurrentUser !== b.isCurrentUser ||
    Boolean(a.confidence > 0) !== Boolean(b.confidence > 0) ||
    unassignedRemote(previous) ||
    unassignedRemote(current)
  ) {
    return false;
  }
  if (a.type === "TEAM" && a.userId && a.confidence > 0) {
    // A mapped teammate can have several voice indices. Only the authenticated
    // host microphone can rely on the missing-diarization fallback.
    return (
      (previous.channel === 0 && a.isCurrentUser) ||
      !(
        a.diarizationIndices.includes(999) || b.diarizationIndices.includes(999)
      )
    );
  }
  return a.diarizationIndices.some(
    (i) => i !== 999 && b.diarizationIndices.includes(i)
  );
}
