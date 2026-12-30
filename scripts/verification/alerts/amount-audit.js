import {
  amounts,
  literalStatus,
} from "../../../packages/meeting-mode/src/analysis/live/amounts";
import { claimSpans } from "../../../packages/meeting-mode/src/analysis/live/claims";
import {
  attachSource,
  sourceFor,
} from "../../../packages/meeting-mode/src/transcript/utterances/source";

function status(term, group) {
  if (term.inconsistentTotal) {
    return "inconsistent_total";
  }
  if (group.restarted || group.range) {
    return "alternatives";
  }
  if (term.approximate) {
    return "approximate";
  }
  if (!term.words.length) {
    return "missing_source";
  }
  if (!(term.unit || term.currency)) {
    return "unspecified_unit";
  }
  return term.verified ? "literal" : "unverified";
}

// Local replay diagnostics. Never export literal amounts, source words or
// nearby utterances. A literal match does not certify the spoken amount.
export function amountEvidence(turn) {
  const source = sourceFor(turn);
  return claimSpans(turn.text).flatMap((span) => {
    const group = amounts(span, source);
    return group.terms.map((term) => ({
      claim: span.index,
      start: term.start,
      end: term.end,
      startSample: term.words[0]?.startSample,
      endSample: term.words.at(-1)?.endSample,
      status: status(term, group),
      literalStatus: literalStatus(term.words, term.literal),
    }));
  });
}

export function finalAmountEvidence(result, evidence) {
  const turn = {
    text: result.transcript,
    sessionId: result.sessionId,
    channel: result.channel,
    utteranceId: "final",
  };
  attachSource(turn, result, evidence);
  return amountEvidence(turn);
}
