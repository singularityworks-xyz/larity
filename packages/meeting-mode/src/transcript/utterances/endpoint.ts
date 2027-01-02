import type { SpeechEvidence, SttResult } from "@larity/stt";
import type { Utterance } from "./types";

const openClause =
  /(?:[,;:]|\b(?:and|but|unless|because|until|the|to|for|by|aur|lekin))$/iu;
const promiseFragment =
  /\b(?:commit|promise|deliver|delivering|guarantee|ship|shipping)\b/iu;
const commercialVerb = /\bwill (?:provide|charge|include)\b/iu;
const qualification =
  /^(?:unless|except|if|only if|subject to|provided that|as long as)\b/iu;
const unfinishedQualification =
  /(?:^|[.!?]\s+)(?:unless|except|if|only if|subject to|provided that|as long as)[,.!]?$/iu;
const amount = /(?:%|\bper\s*cent\b|[$₹€£]\s*\d)/iu;
export const repair =
  /^(?:sorry\b|actually\b|correction\b|i mean(?:t)?\b|no[, ]+wait\b|mera matlab\b|मेरा मतलब)/iu;
// A provider can finalize the cue separately from the corrected value.
const unfinishedRepair =
  /(?:^|[.,;:!।]\s+)(?:sorry(?:,? i mean(?:t)?)?|actually|correction|i mean(?:t)?|no[, ]+wait|mera matlab|मेरा मतलब)[.!।]?$/iu;
const terminal = /[.!?।]$/u;
export const maxWindowMs = 8000;
const amountWindowMs = 1350;
function closedAmount(text: string) {
  const raw = text.trim();
  return (
    terminal.test(raw) &&
    amount.test(raw) &&
    !openClause.test(raw.replace(terminal, ""))
  );
}

export function endpointWindow(
  text: string,
  words: number,
  evidence?: SpeechEvidence,
  commercial = false
): {
  ms: number;
  correctionOnly?: boolean;
  silence?: SpeechEvidence["silence"];
} {
  const raw = text.trim();
  if (
    unfinishedRepair.test(raw) ||
    (commercial && unfinishedQualification.test(raw)) ||
    openClause.test(raw)
  ) {
    return { ms: 1600 };
  }
  if (repair.test(raw) && terminal.test(raw)) {
    return { ms: 0 };
  }
  if (evidence?.resumedPromise || (words <= 12 && amount.test(raw))) {
    const correctionOnly =
      commercial && (!!evidence?.resumedPromise || closedAmount(raw));
    return {
      ms: amountWindowMs,
      correctionOnly,
      silence:
        correctionOnly && !evidence?.resumedPromise
          ? evidence?.silence
          : undefined,
    };
  }
  if (terminal.test(raw)) {
    return { ms: 0 };
  }
  return { ms: promiseFragment.test(raw) ? 1650 : 650 };
}

// All unassigned system voices share one fallback. Unlike an authenticated
// host microphone, it cannot establish continuity across provider endpoints.
export function unassignedRemote(turn: Utterance) {
  return (
    turn.speaker.speakerId === "spk_1999" ||
    turn.speaker.diarizationIndices.includes(1999)
  );
}

export function continuesPending(
  turn: Utterance,
  result: SttResult,
  commercial = false
) {
  if (
    turn.channel !== result.channel ||
    unassignedRemote(turn) ||
    result.diarizationIndex < 0 ||
    !turn.speaker.diarizationIndices.includes(result.diarizationIndex)
  ) {
    return false;
  }
  return (
    adjacentContinuation(turn, result.speechTimestamp, result.start) &&
    continuationText(turn, result.transcript, commercial)
  );
}

export function adjacentContinuation(
  turn: Utterance,
  speechTimestamp: number,
  startOffset: number
) {
  // The same stream may contain missing samples or a capture pause. Require
  // adjacency on both clocks before treating a clause as a continuation.
  const speechGapMs = speechTimestamp - turn.timestamp - turn.duration * 1000;
  const recordingGap = startOffset - turn.startOffset - turn.duration;
  return (
    speechGapMs >= -250 &&
    speechGapMs <= 1500 &&
    recordingGap >= -0.25 &&
    recordingGap <= 1.5
  );
}

const lateQualification =
  /^(?:unless|except(?: for| when| if)?|only if|subject to|provided that|as long as)\s+[^?.!,;]+[.!]?$/iu;
const singleStatement = /^[^?!;]+[.!]$/u;
const extraStatement = /[.!?]\s+\S|\b(?:and|or|also|plus|but)\b|,/iu;
const pricingTerm = /\b(?:discount|offer|price|cost|rate|fee)\b/iu;

export function materiallyQualifies(prior: string, next: string) {
  return (
    lateQualification.test(next.trim()) &&
    singleStatement.test(prior.trim()) &&
    !extraStatement.test(prior) &&
    (promiseFragment.test(prior) ||
      commercialVerb.test(prior) ||
      (amount.test(prior) && pricingTerm.test(prior)))
  );
}

export function continuationText(
  turn: Utterance,
  text: string,
  commercial: boolean
) {
  return (
    repair.test(text.trim()) ||
    unfinishedRepair.test(turn.text) ||
    (commercial && unfinishedQualification.test(turn.text)) ||
    (commercial &&
      (promiseFragment.test(turn.text) ||
        commercialVerb.test(turn.text) ||
        amount.test(turn.text)) &&
      qualification.test(text.trim())) ||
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
