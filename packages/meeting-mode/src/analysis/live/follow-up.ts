import type { Utterance } from "../../transcript/utterances/types";
import type { ClaimSpan } from "./claims";

type Prior = Pick<Utterance, "text" | "topicId" | "timestamp" | "duration">;
export interface FollowUp {
  claim: number;
  ref: number;
  topicId?: string;
}
const proposal =
  /\b(?:let['’]?s|we (?:should|need to|ought to|have to|can))\b/iu;
const defer =
  /\b(?:discuss|handle|address|talk|review|take|follow up|circle back|revisit|cover|resolve|deal with)\b.{0,128}\b(?:offline|later|separately|(?:a |another )?separate (?:meeting|call|discussion|conversation)|another time|at some point)\b/iu;
const transition =
  /\b(?:(?:hand(?:ing)? (?:it |this )?)?(?:back|over) to (?:you|the next)|(?:move|moving) on|next (?:topic|agenda item|speaker)|wrap (?:this |it )?up|(?:close|end) (?:the |this )?(?:meeting|topic|discussion))\b/iu;
const obligation =
  /\b(?:we (?:still )?(?:need|have|ought) to (?:fix|resolve|address|prioriti[sz]e|update|add|get|change|improve|investigate|check|clarify|decide|create|assign|define|follow up|review|implement)|we (?:still )?have (?:some |more |a lot of )?work (?:left )?to do|someone (?:needs|has) to)\b/iu;
const tentative =
  /\?|\b(?:no need|never|(?:should|must|will|do|can|could|have) not|don['’]?t|shouldn['’]?t|wouldn['’]?t|if|suppose|hypothetical)\b/iu;
const deadline =
  /\b(?:today|tomorrow|tonight|(?:mon|tues|wednes|thurs|fri|satur|sun)day|next (?:week|month|meeting|review|call|sprint)|by (?:the end|end of|\d+)|at \d+|eod|eow)\b/iu;
const assigned =
  /\b(?:i['’]ll|i (?:will|can|own)|(?:is|are) (?:already )?(?:handling|working on|responsible for|assigned)|(?:already|since) (?:been )?(?:handled|fixed|resolved|done|assigned)|(?:has|have) been (?:assigned|fixed|resolved|completed)|no longer needed|let['’]?s drop)\b/iu;
const namedOwner =
  /\b(?!We\b|They\b|It\b|That\b)[A-Z][a-z]+ (?:will|owns|is taking|to follow up)\b/u;

export function followUpCue(text: string) {
  return transition.test(text) || (proposal.test(text) && defer.test(text));
}

// No speaker, transcript, model output or evidence identifiers leave the decision.
export type FollowUpTrace =
  | { gate: "blocked" }
  | {
      gate: "deferral" | "handoff";
      intervening?: number;
      result:
        | "request_failed"
        | "incomplete"
        | "no_nomination"
        | "invalid_citation"
        | "below_threshold"
        | "accepted";
    };

export function startFollowUpTrace(
  current: string,
  candidate: FollowUp | undefined,
  historySize: number
): FollowUpTrace | undefined {
  if (!candidate) {
    return followUpCue(current) ? { gate: "blocked" } : undefined;
  }
  if (candidate.ref === 0) {
    return { gate: "deferral", result: "request_failed" };
  }
  return {
    gate: "handoff",
    intervening: historySize - candidate.ref,
    result: "request_failed",
  };
}

const completion =
  /\b(?:(?:it|this|that|change|issue|task|work|request|item) (?:was|is) (?:now |already )?(?:closed|completed|resolved|fixed)|we(?:['’]ve| have) (?:already )?(?:completed|resolved|fixed|closed) (?:it|this|that))\b/iu;
const ownedDiscussion =
  /\b(?:i (?:will )?own|i['’]ll (?:own|schedule|organize)|i (?:have )?(?:scheduled|booked|organized)) (?:the |that |this )?(?:separate |offline )?(?:discussion|conversation|meeting|call|follow[- ]?up)\b/iu;
const anaphoricDeferral =
  /\b(?:discuss|address|review|talk about|handle|revisit|take) (?:(?:it|this|that) )?(?:separately|offline|later)\b/iu;

function settled(text: string) {
  return (
    deadline.test(text) ||
    assigned.test(text) ||
    namedOwner.test(text) ||
    (!tentative.test(text) && completion.test(text))
  );
}

// Narrow the evidence the decision model is allowed to cite. A cue alone
// never sends an alert. The model still checks context and applicability.
export function followUpCandidate(
  spans: ClaimSpan[],
  history: Prior[],
  at?: number
): FollowUp | undefined {
  const current = spans.map((s) => s.text).join(" ");
  if (settled(current)) {
    return;
  }
  const deferral = spans.find(
    (s) => proposal.test(s.text) && defer.test(s.text)
  );
  if (deferral && !tentative.test(current)) {
    const previous = history.at(-1);
    if (
      previous &&
      anaphoricDeferral.test(deferral.text) &&
      (at === undefined ||
        at - previous.timestamp - previous.duration * 1000 <= 45_000) &&
      !tentative.test(previous.text) &&
      ownedDiscussion.test(previous.text)
    ) {
      return;
    }
    return { claim: deferral.index, ref: 0 };
  }
  const handoff = spans.find((s) => transition.test(s.text));
  if (!handoff || tentative.test(handoff.text)) {
    return;
  }
  for (let i = history.length - 1; i >= Math.max(0, history.length - 3); i--) {
    const prior = history[i];
    if (
      !prior ||
      (at !== undefined &&
        at - prior.timestamp - prior.duration * 1000 > 45_000) ||
      settled(prior.text) ||
      transition.test(prior.text)
    ) {
      return;
    }
    if (obligation.test(prior.text) && !tentative.test(prior.text)) {
      return { claim: handoff.index, ref: i + 1, topicId: prior.topicId };
    }
  }
}
