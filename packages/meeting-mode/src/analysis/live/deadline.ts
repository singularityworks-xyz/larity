import type { TurnSource } from "../../transcript/utterances/source";
import { endsStatement, literalSpan } from "./amounts";
import type { ClaimSpan } from "./claims";

const monthDay =
  /\b(january|february|march|april|may|june|july|august|september|october|november|december) (\d{1,2})\b/giu;
const lastDay = new Map(
  Object.entries({
    january: 31,
    february: 28,
    march: 31,
    april: 30,
    may: 31,
    june: 30,
    july: 31,
    august: 31,
    september: 30,
    october: 31,
    november: 30,
    december: 31,
  })
);
const deadline = /\b(?:by|no later than) (?:the )?$/iu;
const earliest =
  /\b(?:cannot|can['’]t|will not|won['’]t) (?:arrive|deliver|ship|finish|start|complete|launch|be (?:ready|delivered|shipped|completed)) before (?:the )?$/iu;
const uncertain =
  /[?"“”]|\b(?:maybe|might|unless|approximately|around|possibly|instead|rather|except|not by|never|next year|last year|this year|\d{4})\b/iu;
const terminal = /^[.!;]?$/u;

function date(span: ClaimSpan, source?: TurnSource) {
  const matches = [...span.text.matchAll(monthDay)];
  const [match] = matches;
  if (!match) {
    return;
  }
  const month = match[1]?.toLowerCase() ?? "";
  const day = Number(match[2]);
  if (
    !(source && endsStatement(span, source)) ||
    matches.length !== 1 ||
    uncertain.test(span.text) ||
    day < 1 ||
    day > (lastDay.get(month) ?? 0) ||
    !terminal.test(span.text.slice(match.index + match[0].length)) ||
    !literalSpan(source, span, match.index, match[0])
  ) {
    return null;
  }
  return { month, day, prefix: span.text.slice(0, match.index) };
}

const count = /\d+(?:[.,]\d+)*/gu;
function consistentCounts(a: string, b: string, previous: string) {
  const left = a.match(count) ?? [];
  const right = b.match(count) ?? [];
  if (!(left.length || right.length)) {
    return true;
  }
  const earlier = previous.match(count) ?? [];
  return right.length === 1 && earlier.length === 1 && earlier[0] === right[0];
}

// Only a definite lower bound later than the agreed upper bound makes
// these statements incompatible. Never infer a year or cross-month order.
export function deadlineEvidence(
  prior: ClaimSpan,
  current: ClaimSpan,
  earlier?: TurnSource,
  now?: TurnSource
) {
  const a = date(prior, earlier),
    b = date(current, now);
  if (a === undefined && b === undefined) {
    return;
  }
  if (
    !(a && b) ||
    a.month !== b.month ||
    !consistentCounts(
      a.prefix,
      b.prefix,
      (earlier?.text.slice(0, prior.start) ?? "") + a.prefix
    ) ||
    !deadline.test(a.prefix) ||
    !earliest.test(b.prefix)
  ) {
    return "unverified";
  }
  return b.day > a.day ? "conflict" : "compatible";
}
