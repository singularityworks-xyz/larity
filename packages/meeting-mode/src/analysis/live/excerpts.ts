import type { Tier4Response } from "../types";
import { type ClaimSpan, claimSpans } from "./claims";

const sentenceEnd = /[.!?।]$/u;
const qualifier =
  /^(?:but (?:only|not|never|unless|if|except|without)|and (?:only|not|never|unless|if|without))\b/iu;
const neutral =
  "Check the original statement and its conditions before relying on these terms.";
const numeric = /[\d$€£₹%]/u;

// Avoid quoting a sentence prefix, a detached subordinate clause, or
// additional independent risks that might belong to a different audience.
function excerpt(text: string, span: ClaimSpan) {
  const spans = claimSpans(text);
  const previous = spans[span.index - 1];
  if (previous && !sentenceEnd.test(previous.text)) {
    return;
  }
  let end = span.end;
  for (let i = span.index + 1; i < spans.length; i++) {
    if (sentenceEnd.test(text.slice(0, end))) {
      break;
    }
    const next = spans[i];
    if (!(next && qualifier.test(next.text)) || numeric.test(next.text)) {
      return;
    }
    end = next.end;
  }
  return text.slice(span.start, end);
}

export function pairedReason(
  response: Tier4Response,
  text: string,
  span: ClaimSpan,
  history?: { text: string; span: ClaimSpan; numericVerified: boolean }
) {
  if (
    response.alertType === "information_risk" ||
    response.alertType === "missing_clarity"
  ) {
    return response.surfaceReason;
  }
  const current = excerpt(text, span);
  const prior = history ? excerpt(history.text, history.span) : undefined;
  if (!current || (history && !prior)) {
    return neutral;
  }
  if (!history?.numericVerified && numeric.test(current + (prior ?? ""))) {
    return neutral;
  }
  const reason = prior
    ? `Now “${current}” Earlier “${prior}”`
    : `Review this statement before agreeing — “${current}”`;
  return reason.length <= 240 ? reason : neutral;
}
