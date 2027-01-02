export interface ClaimSpan {
  end: number;
  index: number;
  start: number;
  text: string;
}

// Assign addresses inside an already-final transcript. These are never STT
// endpoints: the model receives all clauses in order, including negations.
const boundary =
  /(?:[.!?;।](?=\s)|\s+(?=(?:and|also|plus|but|aur|lekin)\s)|,\s+(?=(?:I|we|give|offer|ship|publish|deliver)\b))/giu;

export function claimSpans(text: string): ClaimSpan[] {
  const spans: ClaimSpan[] = [];
  let cursor = 0;
  const append = (end: number) => {
    const raw = text.slice(cursor, end);
    const part = raw.trim();
    if (part) {
      const start = cursor + raw.indexOf(part);
      spans.push({
        start,
        end: start + part.length,
        index: spans.length,
        text: part,
      });
    }
    cursor = end;
  };
  for (const match of text.matchAll(boundary)) {
    append(match.index + match[0].length);
  }
  append(text.length);
  return spans;
}

const pastPeriod =
  /\b(?:historically|at the time|back then|used to|(?:last|previous|prior) (?:month|quarter|year|week|season|period)|(?:old|former|previous) (?:target|goal|rate|price|limit|threshold))\b/iu;
const laterPeriod =
  /\b(?:going forward|from now on|(?:we|I) now|current(?:ly)?|as of today|(?:this|next) (?:month|quarter|year|week|season|period))\b/iu;
const activeAgreement =
  /\b(?:agree(?:d|ment|s)?|sign(?:ed|ing)?|accept(?:ed|ance)?|promis(?:e[ds]?|ing)|commit(?:ted|ment)?|confirm(?:ed)?|approv(?:ed|al)|contract|guarantee[ds]?|renew(?:ed|al)?|must|shall|will|obligat(?:ed|ion)|binding|until|through|remain[s]?|still|(?:this|next) (?:month|quarter|year|week|season|period)|currently|as of today|going forward)\b/iu;
const repudiation =
  /\b(?:never|no longer|refuse|den(?:y|ied)|withdraw|retract|renege|cancel|did not|didn['’]t|cannot|can['’]t)\b/iu;

// A different value in an explicitly historical report is not evidence
// against a later statement. Retain promises, denials and mixed periods.
export function reportsDifferentPeriods(prior: string, current: string) {
  return (
    pastPeriod.test(prior) &&
    laterPeriod.test(current) &&
    !activeAgreement.test(prior) &&
    !repudiation.test(current)
  );
}

const sharedUnderstanding =
  /^(?:(?:that|this|it)(?: is|['’]s)|(?:your|their|our|the|that|this|[\p{L}-]+['’]s) (?:reasoning|explanation|interpretation|reading|take) (?:is|matches)) (?:my ){1,2}(?:understanding|interpretation|reading|take)(?: (?:too|as well|also|exactly))?[.!]?$/iu;
const contraryPosition =
  /\b(?:no|not|disagree\w*|reject\w*|disput\w*|oppose\w*|incorrect|wrong|false|different|incompatible|\w+n['’]t)\b/iu;

// A short restatement of agreement has no independent change of terms.
// Keep the model's judgment if a prior commitment or denial is at stake.
export function confirmsUnderstanding(prior: string, current: string) {
  return (
    sharedUnderstanding.test(current.trim()) &&
    !repudiation.test(prior) &&
    !activeAgreement.test(prior) &&
    !contraryPosition.test(prior)
  );
}

// A coverage statement identifies a measurement, without specifying a
// value or changing its terms. Keep denials, limits and mixed claims open.
const measurementCoverage =
  /^we (?:do )?have (?:metrics?|(?:key )?(?:performance )?indicators?|k?pis?) (?:on|for|of) [\p{L}-]+(?: [\p{L}-]+){0,9}[,.!]*$/iu;
const coverageChange =
  /\b(?:only|just|except|exclusively|without|none|nothing|zero|lack\w*|missing|absent|unavailable|exclude\w*|stop\w*|drop\w*|discontinu\w*|forbid\w*|prohibit\w*|yet to)\b/iu;

function hasCoverageConflict(text: string) {
  return (
    coverageChange.test(text) ||
    activeAgreement.test(text) ||
    contraryPosition.test(text) ||
    repudiation.test(text)
  );
}

export function reportsMeasurementCoverage(prior: string, claim: string) {
  return (
    measurementCoverage.test(claim) &&
    !hasCoverageConflict(prior) &&
    !hasCoverageConflict(claim)
  );
}
