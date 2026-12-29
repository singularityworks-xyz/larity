import type { SpeechWord } from "@larity/stt";
import type { TurnSource } from "../../transcript/utterances/source";
import type { ClaimSpan } from "./claims";

// Preserve literal terms. Unsupported forms are not converted or extrapolated.
const valuePattern =
  /(?<![\p{L}\d.,:])(?<currency>[$€£₹]|USD\s+|EUR\s+|GBP\s+|INR\s+)?(?<number>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?<scale>k|m|b|\s+thousand|\s+million|\s+billion)?(?<unit>%|\s+(?:percent|dollars?|euros?|rupees?|units?|seats?|licenses?|hours?))?(?![\p{L}\d:]|[.,]\d)/giu;
const billing =
  /^\s*(?:\/|per\s+)(month|year|week|day|hour|seat|unit)\b|^\s+(monthly|annually|weekly|daily)\b/iu;
const approximate = /\b(?:about|approximately|around|roughly|nearly)\s*$/iu;
const restatement =
  /\b(?:sorry|actually|rather|i mean|correction|make that)\b/iu;
const rangeJoin = /^\s*(?:-|–|—|to|through)\s*$/iu;
const punctuation = /[.,!?;]+$/u;

export interface Amount {
  approximate: boolean;
  billingPeriod: string;
  currency: string;
  end: number;
  literal: string;
  scale: string;
  start: number;
  subject: string;
  unit: string;
  value: string;
  verified: boolean;
  words: SpeechWord[];
}

function findWords(source: TurnSource, start: number, end: number) {
  const fragment = source.fragments.findLast((f) => f.offset <= start);
  if (
    !fragment?.evidence?.complete ||
    end > fragment.offset + fragment.text.length
  ) {
    return [];
  }
  const words = fragment.evidence.parts.flatMap((p) => p.words);
  const matched: SpeechWord[] = [];
  let cursor = fragment.offset;
  for (const word of words) {
    const text = word.formatted;
    const actual = source.text.slice(cursor, cursor + text.length);
    if (actual.toLowerCase() !== text.toLowerCase()) {
      return [];
    }
    const wordEnd = cursor + text.length;
    if (cursor < end && wordEnd > start) {
      matched.push(word);
    }
    if (wordEnd >= end) {
      return matched;
    }
    cursor = wordEnd + 1;
  }
  return [];
}

function supported(words: SpeechWord[], literal: string) {
  if (
    !words.length ||
    words.some((w) => w.confidence === null || w.confidence < 0.9)
  ) {
    return false;
  }
  // Formatting can introduce a currency, decimal or scale even with very
  // high recognition confidence. Require independent literal agreement.
  const raw = words
    .map((w) => w.raw)
    .join(" ")
    .replace(punctuation, "");
  return raw.toLowerCase() === literal.toLowerCase();
}

export function amounts(span: ClaimSpan, source?: TurnSource) {
  const terms: Amount[] = [];
  for (const match of span.text.matchAll(valuePattern)) {
    const groups = match.groups;
    if (!groups?.number) {
      continue;
    }
    const start = span.start + match.index;
    const end = start + match[0].length;
    const after = span.text.slice(end - span.start);
    const period = billing.exec(after);
    const words =
      source?.complete && source.text.slice(span.start, span.end) === span.text
        ? findWords(source, start, end)
        : [];
    const currency = (groups.currency ?? "").trim().toUpperCase();
    const unit = (groups.unit ?? "").trim().toLowerCase();
    terms.push({
      start,
      end,
      literal: match[0],
      value: groups.number.replaceAll(",", ""),
      currency,
      unit,
      scale: (groups.scale ?? "").trim().toLowerCase(),
      billingPeriod: (period?.[1] ?? period?.[2] ?? "").toLowerCase(),
      approximate: approximate.test(span.text.slice(0, match.index)),
      subject: span.text,
      words,
      verified: !!(currency || unit) && supported(words, match[0]),
    });
  }
  const [first, last] = terms;
  const range =
    terms.length === 2 &&
    first &&
    last &&
    rangeJoin.test(
      span.text.slice(first.end - span.start, last.start - span.start)
    )
      ? [first, last]
      : undefined;
  return { terms, range, restarted: restatement.test(span.text) };
}

export function comparableAmounts(
  left: ReturnType<typeof amounts>,
  right: ReturnType<typeof amounts>
) {
  const [a] = left.terms,
    [b] = right.terms;
  if (
    !(a && b) ||
    left.terms.length !== 1 ||
    right.terms.length !== 1 ||
    left.restarted ||
    right.restarted
  ) {
    return false;
  }
  return (
    a.verified &&
    b.verified &&
    !a.approximate &&
    !b.approximate &&
    sameUnits(a, b)
  );
}

function sameUnits(a: Amount, b: Amount) {
  return (
    a.currency === b.currency &&
    a.scale === b.scale &&
    a.unit === b.unit &&
    a.billingPeriod === b.billingPeriod
  );
}

const materialUnit =
  /[$€£₹%]|\b(?:usd|eur|gbp|inr|percent|dollars?|euros?|rupees?|units?|seats?|licenses?)\b/iu;

// A threshold decision needs a traceable term. Do not resolve shorthand
// from the rule itself or silently select one side of a restatement.
export function supportedTerm(
  span: ClaimSpan,
  source?: TurnSource,
  rule?: string
) {
  const current = amounts(span, source);
  const material = current.terms.some((term) => term.currency || term.unit);
  if (!(material || materialUnit.test(span.text))) {
    return !(current.terms.length && rule && materialUnit.test(rule));
  }
  const [term] = current.terms;
  if (!term?.verified || term.approximate || current.terms.length !== 1) {
    return false;
  }
  if (!rule) {
    return true;
  }
  const thresholds = amounts({
    index: 0,
    text: rule,
    start: 0,
    end: rule.length,
  }).terms.filter((t) => t.currency || t.unit);
  return thresholds.length === 0 || thresholds.every((t) => sameUnits(t, term));
}
