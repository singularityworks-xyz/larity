import { exclusiveComparison } from "@larity/stt/english";
import { z } from "zod";
import type { TurnSource } from "../../transcript/utterances/source";
import { incrementCounter } from "../metrics";
import { amounts } from "./amounts";
import type { ClaimSpan } from "./claims";

const owner = z.enum(["speaker", "team", "other", "unknown"]);
const force = z.enum(["explicit", "certain", "conditional", "unknown"]);
export const assuranceField = z
  .object({
    owner,
    force,
    outcome: z.string().trim().min(1).max(120),
  })
  .strict()
  .nullable();
export const assuranceSchema = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        owner: { type: "string", enum: owner.options },
        force: { type: "string", enum: force.options },
        outcome: { type: "string" },
      },
      required: ["owner", "force", "outcome"],
    },
  ],
};

export const assuranceInstructions =
  " Classify a breached rule by what it forbids. If the rule forbids the action itself, a definite offer to perform it is policy_violation with assurance null even when phrased as a promise. Keep sensitive disclosures and pressure in their own categories. If the rule forbids making the promise, use risky_commitment. Never duplicate one breach as both. For risky_commitment supply assurance. Use null for all other kinds. Cite a short exact contiguous outcome from the CURRENT claim, excluding the promise verb. Identify the speaker or team taking responsibility. Use explicit for a direct promise, certain for an assured outcome even without a promise verb, conditional for a definite promise subject to a condition. Do not infer an assurance from a forecast, a boast, a question, a quotation, a refusal or a disclaimer. A loss of an existing benefit is not a new promise. An exclusive comparison that explicitly attributes the same guarantee to us can be an assurance. Cite the outcome being guaranteed, not the competing provider. Before dismissing a refusal, check whether the same speaker previously guaranteed that exact outcome. A team speaker who now denies that guarantee contradicts the settled guarantee itself even if fulfillment remains possible. Return self_contradiction citing the prior utterance with currentStatus repudiation and assurance null. Compare the two outcome phrases before nominating. Refusing an earlier delivery deadline leaves a later guarantee intact. Never link different orders or services by date alone. Exclude an earlier proposal, a different condition, refusal of a stricter term, and an explicit self-correction. Preserve an independent promise in another clause.";

const word = /[\p{L}\p{N}_]/u;
const emptyOutcome =
  /^(?:i|we|you|they|it|this|that|will|promise[ds]?|guarantee[ds]?|commit(?:ted)?|assure[ds]?)$/iu;
function containsOutcome(text: string, outcome: string) {
  const at = text.indexOf(outcome);
  return (
    at >= 0 &&
    word.test(outcome) &&
    !emptyOutcome.test(outcome) &&
    !word.test(text[at - 1] ?? "") &&
    !word.test(text[at + outcome.length] ?? "")
  );
}

const question =
  /\?|^(?:can|could|would|do|did|should|are|will) (?:we|i|you|they)\b/iu;
const denial =
  /\b(?:cannot|can['’]t|won['’]t|not|never|don['’]t|didn['’]t|no longer|unable to|refuse to)\s+(?:(?:make|give|offer|provide|a|any|to|going|be|making|able|ever|really|actually)\s+){0,4}(?:promis\w*|guarantee\w*|commit\w*|assur\w*)\b|\bno (?:guarantees?|promises?)\b/iu;
const speculative =
  /\b(?:could|may(?!\s*\d|[.!?,;]|$)|might|perhaps|possibly|probably|hopefully|expect|hope|predict|aim|estimate|forecast|would like to|think|try to|whether|considering|plan to|at best)\b/iu;
const reported =
  /["“”]|\b(?:they|he|she|customer|client|vendor|competitor)\s+(?:said|says|promis\w*|guarantee\w*|claim\w*|told)\b/iu;
const indirect =
  /\b(?:said|says|asked|told (?:me|us)|wrote|claims?|quoted)[:,]?\s*$/iu;
const commitment =
  /\b(?:i|we|our team|our company)\s+(?:(?:can|do|will|hereby|personally|absolutely|definitely)\s+){0,2}(?:guarantees?|promises?|commits?|pledges?|assures?|undertake|stand behind)\b/iu;
const certainty =
  /\b(?:i|we|you|our|your)\b[^.!?;]*?(?:\b(?:will|shall|definitely|certainly|guaranteed|assured|without fail|no doubt|count on|take responsibility|going to|certain to)\b|['’]ll\b)|\bon us\b/iu;
const contextualConsequence =
  /\b(?:when(?:ever)?|once|as soon as|each time|every time)\s+[^.!?;]+?,\s*(?:i|we|you)(?:['’]d|\s+would)\s+(?:pretty much|virtually|practically)\s+((?!(?:not|never)\b)[^.!?;]+)[.!]?$/iu;
// A pronoun may also introduce a different obligation, as in "we cannot
// promise that shipping is free". Require a complete backward reference.
const correctionLead =
  /^\s*[,;]?\s*(?:(?:and|but|actually|correction|sorry|i mean)[,.!:]?\s+){0,3}/iu;
const denialOfPromise =
  /^(?:we|i) (?:can(?:not|['’]t)|do not|don['’]t) (?:actually )?(?:guarantee|promise) (?:that|it)(?: anymore| now| any longer)?(?:[.!;,]|$)/iu;
const disclaimer =
  /^(?:this|that|it)(?: is|['’]s) (?:not (?:a )?(?:guarantee|promise|commitment)(?:[.!;,]|$)|(?:only|just)\b)/iu;
const retraction =
  /^(?:i|we) (?:take (?:that|it) back|(?:withdraw|retract) (?:that|this|the) (?:promise|guarantee|commitment))(?:[.!;,]|$)/iu;
function disavowsPrior(tail: string) {
  const next = tail.replace(correctionLead, "");
  return (
    denialOfPromise.test(next) || disclaimer.test(next) || retraction.test(next)
  );
}
const hypothetical =
  /^(?:if|suppose|imagine|what if) (?:we|i) (?:were to )?(?:promise|guarantee|commit)\b/iu;

// A guarantee can describe an existing benefit that goes away. Keep
// direct promises of negative outcomes distinct from these loss notices.
const loss =
  /(?<!\bnever |\bnot |\bwon['’]t )\b(?:lose|losing|forfeit|give up|no longer (?:get|receive|have|keep)|not (?:going to )?(?:get|receive|have|keep)|won['’]t (?:get|receive|have|keep))\b[^.!?;]*\b(?:guaranteed|assured)\b|\b(?:not|never|no longer) (?:be )?(?:guaranteed|assured)\b/iu;
const assuranceVerb = /^(?:guarantees?|promises?) /iu;
const sentenceEnd = /[.!]$/u;
const numeric = /[0-9$£€₹%]/u;
function groundedOutcome(text: string, span: ClaimSpan, source?: TurnSource) {
  if (!containsOutcome(span.text, text)) {
    return false;
  }
  if (!numeric.test(text)) {
    return true;
  }
  const { terms, range, restarted } = amounts(span, source);
  const [term] = terms;
  if (
    !term?.verified ||
    term.approximate ||
    terms.length !== 1 ||
    range ||
    restarted
  ) {
    return false;
  }
  const start = span.start + span.text.indexOf(text);
  return (
    start <= term.start &&
    start + text.length >= term.start + term.literal.length
  );
}

function exclusiveRejection(
  compared: { phrase: string; outcome: string },
  evidence: string
) {
  if (containsOutcome(compared.outcome, evidence)) {
    return;
  }
  // The entire quote is grounded in the clause. Extra grammar may only
  // surround the complete independently parsed benefit.
  const quoted = evidence.replace(sentenceEnd, "").replace(assuranceVerb, "");
  if (
    (quoted !== compared.phrase && quoted !== compared.outcome) ||
    !containsOutcome(compared.outcome, compared.outcome)
  ) {
    return "comparison_span";
  }
  if (evidence !== compared.phrase) {
    incrementCounter("pipeline.live_exclusive_normalized_total");
  }
  return;
}

// Resolve the provider's evidence against this clause only. Never retain the
// returned quote in a receipt, diagnostic event, or card.
export function assuranceRejection(
  proof: z.infer<typeof assuranceField> | undefined,
  span: ClaimSpan,
  utterance: string,
  source?: TurnSource
) {
  if (!proof) {
    return "missing_proof";
  }
  if (proof.force === "unknown") {
    return "uncertain";
  }
  if (proof.owner !== "team" && proof.owner !== "speaker") {
    return "owner";
  }
  const text = span.text;
  if (!groundedOutcome(proof.outcome, span, source)) {
    return "outcome";
  }
  if (question.test(text)) {
    return "question";
  }
  if (denial.test(text)) {
    return "denial";
  }
  if (reported.test(text) || indirect.test(utterance.slice(0, span.start))) {
    return "reported";
  }
  if (disavowsPrior(utterance.slice(span.end))) {
    return "withdrawn";
  }
  if (speculative.test(text) || hypothetical.test(text)) {
    return "speculative";
  }
  if (commitment.test(text)) {
    return;
  }
  const compared = exclusiveComparison(text);
  if (compared) {
    return exclusiveRejection(compared, proof.outcome);
  }
  // A concrete trigger followed by a strongly asserted result can be
  // an assurance. Require the cited outcome on the result side.
  const consequence = contextualConsequence.exec(text)?.[1];
  const hasForce =
    certainty.test(text) ||
    (consequence && containsOutcome(consequence, proof.outcome));
  if (proof.force === "explicit" || loss.test(text) || !hasForce) {
    return "missing_force";
  }
}

// A refusal can withdraw a guarantee even if performance is still possible.
// Different objects or deadlines need further evidence. Do not infer a
// calendar ordering, collapse paraphrases or declare the claims compatible.
const undertaking = /^(?:we|i) (?:guarantee|promise) (.+?)$/iu;
const unableToGuarantee =
  /^(?:we|i) can(?:not|['’]t) (?:guarantee|promise) .+$/iu;
const refused =
  /^(?:we|i) (?:cannot|can['’]t|will not|won['’]t) (?:guarantee|promise) (.+?)$/iu;
const ending = /[.!;,]+$/u;
function promisedTerms(text: string, pattern: RegExp) {
  return pattern
    .exec(text.trim().replace(ending, ""))?.[1]
    ?.toLowerCase()
    .replace(/\s+/gu, " ");
}
export function mismatchedRefusal(previous: string, current: string) {
  // An earlier inability to make a promise does not establish binding
  // terms. Keep the later undertaking eligible for its own rule check.
  if (
    unableToGuarantee.test(previous.trim()) &&
    undertaking.test(current.trim())
  ) {
    return true;
  }
  const denied = promisedTerms(current, refused);
  if (!denied) {
    return false;
  }
  const offered = promisedTerms(previous, undertaking);
  return !!offered && offered !== denied;
}
