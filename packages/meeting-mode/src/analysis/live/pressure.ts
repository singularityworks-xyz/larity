import { attributable } from "../speaker-state/identity";
import type { Tier4Context } from "../types";
import { type ClaimSpan, claimSpans } from "./claims";

export const pressureInstructions =
  " For pressure_detected require an attributable external ultimatum with a concrete adverse consequence, or a repeated urgent demand for the same action from that person. For repetition cite the earlier utterance ref. Never infer pressure from emotion, a routine deadline, a reported threat or a question.";

const sentenceEnd = /[.!?]$/u;
const sentenceBreak = /(?<=[.!?])\s/u;
const future = /\b(?:i|we)(?:['’]ll| (?:will|shall)) /iu;
const indirect =
  /[?"“”]|\b(?:said|says|asked|wrote|quoted|suppose|imagine|hypothetical|example|joking|kidding|might|perhaps|possibly|maybe)\b/iu;
const condition = /^(?:if you (?:refuse|fail|do not|don['’]t)|unless you)\b/iu;
const consequence =
  /^(?:i|we)(?:['’]ll| (?:will|shall))? (?:cancel|terminate|walk away|leave|pull out|withdraw|go elsewhere|switch providers|take (?:our|my) business elsewhere)\b/iu;
const imperative =
  /^(?:please |you (?:must|need to|have to) )?(?:sign|approve|accept|pay|give|send|agree|commit|deliver|waive|lower|reduce|confirm|decide|close)\b/iu;
const alternative = /\b(?:or(?: else)?|otherwise)\s+/iu;
const urgent = /\s+(?:right now|now|immediately|at once)[.!]?$/iu;
const unsafe =
  /\b(?:not|never|no|unless|except|if|otherwise|or|but)\b|n['’]t\b/iu;
const trailing = /^\s*[,;]?\s*(?:but|unless|except|only if|if|and only)\b/iu;

function standalone(span: ClaimSpan, text: string) {
  const before = text.slice(0, span.start).trimEnd();
  return (
    (!before || sentenceEnd.test(before)) &&
    !indirect.test(span.text) &&
    !trailing.test(text.slice(span.end))
  );
}

export function directPressure(span: ClaimSpan, text: string) {
  if (!standalone(span, text)) {
    return false;
  }
  if (condition.test(span.text)) {
    const sentence = text.slice(span.start).split(sentenceBreak, 1)[0] ?? "";
    const at = sentence.search(future);
    return (
      at > 0 &&
      !indirect.test(sentence) &&
      !unsafe.test(sentence.slice(at)) &&
      consequence.test(sentence.slice(at))
    );
  }
  const [request, threat] = span.text.split(alternative);
  return !!(
    request &&
    threat &&
    imperative.test(request) &&
    !unsafe.test(request) &&
    !unsafe.test(threat) &&
    consequence.test(threat)
  );
}

function demand(span: ClaimSpan, text: string) {
  if (
    !(
      standalone(span, text) &&
      imperative.test(span.text) &&
      urgent.test(span.text)
    ) ||
    unsafe.test(span.text)
  ) {
    return;
  }
  return span.text.replace(urgent, "").toLowerCase().trim();
}

// Repetition requires a unique earlier, independently attributed utterance.
// A repeated clause inside one provider final is insufficient.
export function repeatedDemand(ctx: Tier4Context, span: ClaimSpan, id: string) {
  const action = demand(span, ctx.utterance);
  const turns = ctx.recentUtterances.filter(
    (t) => t.sessionId === ctx.sessionId && `utterance:${t.utteranceId}` === id
  );
  const [prior] = turns;
  if (
    !(action && prior) ||
    turns.length !== 1 ||
    ctx.triggerTimestamp === undefined ||
    !Number.isFinite(ctx.triggerTimestamp) ||
    !(
      prior.duration > 0 &&
      prior.timestamp >= 0 &&
      prior.timestamp + prior.duration * 1000 <= ctx.triggerTimestamp
    ) ||
    prior.utteranceId === ctx.triggerUtteranceId
  ) {
    return;
  }
  if (
    !attributable(prior.speaker) ||
    prior.speaker.type !== "EXTERNAL" ||
    prior.speaker.speakerId !== ctx.speaker.speakerId ||
    prior.speaker.userId !== ctx.speaker.userId
  ) {
    return;
  }
  const matches = claimSpans(prior.text).filter(
    (candidate) => demand(candidate, prior.text) === action
  );
  return matches.length === 1 ? matches[0] : undefined;
}
