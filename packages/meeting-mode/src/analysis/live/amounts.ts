import type { SpeechWord } from "@larity/stt";
import type { TurnSource } from "../../transcript/utterances/source";
import type { ClaimSpan } from "./claims";

// Preserve literal terms. Unsupported forms are not converted or extrapolated.
const valuePattern =
  /(?<![\p{L}\d.,:])(?<currency>[$€£₹]|USD\s+|EUR\s+|GBP\s+|INR\s+)?(?<number>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?<scale>k|m|b|\s+thousand|\s+million|\s+billion)?(?<unit>%|\s+(?:percent|dollars?|euros?|rupees?|units?|seats?|licenses?|hours?))?(?![\p{L}\d:]|[.,]\d)/giu;
const billing =
  /^(?:\s*\/\s*|\s+(?:per|each)\s+)([a-z]+)\b|^\s+(?:a|an)\s+(month|year|week|day|hour|seat|unit|user|quarter)\b|^\s+(?:billed\s+)?(monthly|annually|yearly|weekly|daily|hourly|quarterly)\b/iu;
const cadence = new Map([
  ["monthly", "month"],
  ["annually", "year"],
  ["yearly", "year"],
  ["weekly", "week"],
  ["daily", "day"],
  ["hourly", "hour"],
  ["quarterly", "quarter"],
]);

// Preserve the entire denominator, e.g. "per seat per month". A role
// or billing period introduced by formatting needs independent support too.
function billingBasis(after: string) {
  const parts: string[] = [];
  let length = 0;
  let match = billing.exec(after);
  while (match) {
    const part = (match[1] ?? match[2] ?? match[3] ?? "").toLowerCase();
    parts.push(cadence.get(part) ?? part);
    length += match[0].length;
    match = billing.exec(after.slice(length));
  }
  return { length, period: parts.join("/") };
}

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
  inconsistentTotal?: boolean;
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

export function literalStatus(words: SpeechWord[], literal: string) {
  if (!words.length) {
    return "missing_source";
  }
  if (words.some((w) => w.confidence === null || w.confidence < 0.9)) {
    return "low_confidence";
  }
  // Formatting can introduce a currency, decimal or scale even with very
  // high recognition confidence. Require independent literal agreement.
  const raw = words
    .map((w) => w.raw)
    .join(" ")
    .replace(punctuation, "");
  return raw.toLowerCase() === literal.toLowerCase()
    ? "supported"
    : "format_change";
}

function supported(words: SpeechWord[], literal: string) {
  return literalStatus(words, literal) === "supported";
}

function extract(span: ClaimSpan, source?: TurnSource) {
  const terms: Amount[] = [];
  for (const match of span.text.matchAll(valuePattern)) {
    const groups = match.groups;
    if (!groups?.number) {
      continue;
    }
    const start = span.start + match.index;
    const end = start + match[0].length;
    const after = span.text.slice(end - span.start);
    const basis = billingBasis(after);
    const literal = match[0] + after.slice(0, basis.length);
    const words =
      source?.complete && source.text.slice(span.start, span.end) === span.text
        ? findWords(source, start, end + basis.length)
        : [];
    const currency = (groups.currency ?? "").trim().toUpperCase();
    const unit = (groups.unit ?? "").trim().toLowerCase();
    terms.push({
      start,
      end: end + basis.length,
      literal,
      value: groups.number.replaceAll(",", ""),
      currency,
      unit: unit === "percent" ? "%" : unit,
      scale: (groups.scale ?? "").trim().toLowerCase(),
      billingPeriod: basis.period,
      approximate: approximate.test(span.text.slice(0, match.index)),
      subject: span.text,
      words,
      verified: !!(currency || unit) && supported(words, literal),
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

const sumCue =
  /\b(?:total(?:s|ing|led)?(?:\s+(?:is|of|to|will be))?|comes? to|adds? up to)\s*[:=]?\s*$/iu;
const plusCue = /(?:\bplus\b|\+)/iu;
const joinedTotal =
  /^(?:\s+(?:in|for|of)\s+[\p{L} -]{1,36})?\s*[.,;:]?\s*(?:(?:so|and|bringing|for|with|the|a|that|it|which|our|combined|grand)\s+)*$/iu;
const unrelated = /[!?]|\.(?:\s+|$)/u;

// Work only with explicit addends in this source. Never infer a missing
// scale or replace a stated total with a computed number.
function exactSum(addends: Amount[], total: Amount) {
  const parts = [total, ...addends].map(({ value }) => value.split("."));
  if (
    parts.some(
      ([whole, fraction]) =>
        (whole?.length ?? 0) > 32 || (fraction?.length ?? 0) > 16
    )
  ) {
    return false;
  }
  const places = parts.reduce(
    (max, [, fraction]) => Math.max(max, fraction?.length ?? 0),
    0
  );
  const [expected, ...values] = parts.map(([whole, fraction = ""]) =>
    BigInt(whole + fraction.padEnd(places, "0"))
  );
  return values.reduce((sum, value) => sum + value, 0n) === expected;
}

function inconsistentTotal(source: TurnSource, term: Amount) {
  const prefix = source.text.slice(0, term.start);
  if (!(sumCue.test(prefix) && plusCue.test(prefix))) {
    return false;
  }
  const { terms } = extract(
    { text: prefix, index: 0, start: 0, end: prefix.length },
    source
  );
  const last = terms.at(-1);
  if (!last) {
    return false;
  }
  const tail = prefix.slice(last.end);
  const cue = sumCue.exec(tail);
  if (tail.length > 96 || !cue || !joinedTotal.test(tail.slice(0, cue.index))) {
    return false;
  }

  return unsupportedSum(prefix, terms, last, term);
}

function unsupportedSum(
  prefix: string,
  terms: Amount[],
  last: Amount,
  term: Amount
) {
  // Walk only the uninterrupted sum immediately preceding this total.
  // A matching suffix can still omit a fee or an incompatible unit.
  const addends = [last];
  let right = last;
  let hasRange = false;
  let hasSum = false;
  for (let i = terms.length - 2; i >= 0; i--) {
    const left = terms[i];
    if (!left) {
      break;
    }
    const between = prefix.slice(left.end, right.start);
    if (unrelated.test(between)) {
      break;
    }
    if (rangeJoin.test(between)) {
      hasRange = true;
    } else if (plusCue.test(between)) {
      hasSum = true;
    } else {
      break;
    }
    addends.push(left);
    right = left;
  }
  return (
    hasSum &&
    (hasRange ||
      addends.some(
        (item) => !item.verified || item.approximate || !sameUnits(item, term)
      ) ||
      !exactSum(addends, term))
  );
}

export function amounts(span: ClaimSpan, source?: TurnSource) {
  const result = extract(span, source);
  const [term] = result.terms;
  if (
    source &&
    term?.verified &&
    result.terms.length === 1 &&
    inconsistentTotal(source, term)
  ) {
    term.verified = false;
    term.inconsistentTotal = true;
  }
  return result;
}

const leadingZeros = /^0+(?=\d)/u;
const trailingZeros = /0+$/u;

function decimal(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return [
    whole?.replace(leadingZeros, ""),
    fraction.replace(trailingZeros, ""),
  ].join(".");
}

export function comparableAmounts(
  left: ReturnType<typeof amounts>,
  right: ReturnType<typeof amounts>,
  requireDifferentValues = false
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
    sameUnits(a, b) &&
    (!requireDifferentValues || decimal(a.value) !== decimal(b.value))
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

// Only interpret a single explicit approval boundary. Compound obligations,
// exceptions and additional policy text remain subject to normal review.
const approvalPrefix =
  /^(?:[^.?!:\n]+:\s*)?[a-z -]*[a-z]\s+(above|over|more than|at least|below|under|less than|at most)\s*$/iu;
const approvalSuffix =
  /^\s+(?:require|requires|need|needs)\s+(?:[a-z-]+\s+){0,3}approval[.]?$/iu;
const compound = /\b(?:and|or|except|unless|not|without|if|no|never)\b/iu;

function approvalBoundary(rule: string, limit: Amount) {
  const prefix = rule.slice(0, limit.start);
  if (compound.test(rule) || !approvalSuffix.test(rule.slice(limit.end))) {
    return;
  }
  return approvalPrefix.exec(prefix)?.[1]?.toLowerCase();
}

function compareDecimal(value: string, limit: string) {
  const a = decimal(value),
    b = decimal(limit);
  const difference = a.indexOf(".") - b.indexOf(".");
  if (difference) {
    return difference;
  }
  if (a === b) {
    return 0;
  }
  return a > b ? 1 : -1;
}

function restrictedSide(relation: string, comparison: number) {
  switch (relation) {
    case "at least":
      return comparison >= 0;
    case "at most":
      return comparison <= 0;
    case "below":
    case "under":
    case "less than":
      return comparison < 0;
    default:
      return comparison > 0;
  }
}

function thresholdsFor(rule: string) {
  return amounts({
    index: 0,
    text: rule,
    start: 0,
    end: rule.length,
  }).terms.filter((t) => t.currency || t.unit);
}

// A threshold decision needs a traceable term. Do not resolve shorthand
// from the rule itself or silently select one side of a restatement.
function supportedAmount(
  current: ReturnType<typeof amounts>,
  text: string,
  rule: string | undefined,
  thresholds: Amount[]
) {
  const material = current.terms.some((t) => t.currency || t.unit);
  if (!(material || materialUnit.test(text))) {
    return !(current.terms.length && rule && materialUnit.test(rule));
  }
  const [term] = current.terms;
  return (
    !!term?.verified &&
    !term.approximate &&
    current.terms.length === 1 &&
    thresholds.every((t) => sameUnits(t, term))
  );
}

export function supportedTerm(
  span: ClaimSpan,
  source?: TurnSource,
  rule?: string
) {
  return supportedAmount(
    amounts(span, source),
    span.text,
    rule,
    rule ? thresholdsFor(rule) : []
  );
}

// "Change X from A to B" is an instruction with a destination. A range
// or a restart does not have that meaning. Never discard the original pair.
const discountInstruction =
  /^(?:for [\p{L} -]{1,80},\s*)?(?:please )?(change|increase|raise|lower|reduce|decrease) (?:the |our )?discount from\s+$/iu;
const discountRule = /^(?:[^.?!:\n]+:\s*)?discounts?\s+/iu;
const toDestination = /^\s+to\s+$/iu;
const endInstruction = /^[.!]?$/u;
const increasing = /^(?:increase|raise)$/iu;
const decreasing = /^(?:lower|reduce|decrease)$/iu;
function instructedDiscount(
  span: ClaimSpan,
  current: ReturnType<typeof amounts>,
  rule: string,
  limit: Amount
) {
  const [from, to] = current.range ?? [];
  if (
    !(from?.verified && to?.verified) ||
    from.approximate ||
    to.approximate ||
    current.restarted ||
    from.unit !== "%" ||
    !sameUnits(from, to) ||
    !sameUnits(to, limit) ||
    !discountRule.test(rule)
  ) {
    return;
  }
  const before = span.text.slice(0, from.start - span.start);
  const verb = discountInstruction.exec(before)?.[1];
  if (
    !(
      verb &&
      toDestination.test(
        span.text.slice(from.end - span.start, to.start - span.start)
      ) &&
      endInstruction.test(span.text.slice(to.end - span.start))
    )
  ) {
    return;
  }
  const delta = compareDecimal(to.value, from.value);
  if (
    !delta ||
    (delta < 0 && increasing.test(verb)) ||
    (delta > 0 && decreasing.test(verb))
  ) {
    return;
  }
  return to;
}

export function assessRuleAmount(
  span: ClaimSpan,
  source?: TurnSource,
  rule?: string
) {
  const current = amounts(span, source);
  const thresholds = rule ? thresholdsFor(rule) : [];
  const [limit] = thresholds;
  if (rule && limit && thresholds.length === 1 && current.range) {
    if (!(source && endsStatement(span, source))) {
      return "unverified";
    }
    const relation = approvalBoundary(rule, limit);
    const destination = instructedDiscount(span, current, rule, limit);
    if (!(relation && destination)) {
      return "unverified";
    }
    return restrictedSide(
      relation,
      compareDecimal(destination.value, limit.value)
    )
      ? "review"
      : "compatible";
  }
  if (!supportedAmount(current, span.text, rule, thresholds)) {
    return "unverified";
  }
  if (!(rule && limit) || thresholds.length !== 1) {
    return "review";
  }
  const relation = approvalBoundary(rule, limit);
  if (!relation) {
    return "review";
  }
  const [term] = current.terms;
  if (!term?.verified) {
    return "unverified";
  }
  return restrictedSide(relation, compareDecimal(term.value, limit.value))
    ? "review"
    : "compatible";
}

// Quoting a number requires matching speech tokens, not a unit conversion.
const figures = /\S*[\d$£€₹%]\S*/gu;
export function verifiedFigures(
  source: TurnSource | undefined,
  span: ClaimSpan,
  text: string
) {
  for (const match of text.matchAll(figures)) {
    const literal = match[0].replace(punctuation, "");
    if (
      !literalSpan(
        source,
        { ...span, text, end: span.start + text.length },
        match.index,
        literal
      )
    ) {
      return false;
    }
  }
  return true;
}

// A calendar date carries its own unit. Validate both tokens together
// without assigning a unit to other bare numbers in the same sentence.
export function literalSpan(
  source: TurnSource | undefined,
  span: ClaimSpan,
  offset: number,
  text: string
) {
  if (
    !source?.complete ||
    source.text.slice(span.start, span.end) !== span.text
  ) {
    return false;
  }
  const start = span.start + offset;
  return supported(findWords(source, start, start + text.length), text);
}

const fullStop = /[.!?।]$/u;
export function endsStatement(span: ClaimSpan, source: TurnSource) {
  return fullStop.test(span.text) || !source.text.slice(span.end).trim();
}
