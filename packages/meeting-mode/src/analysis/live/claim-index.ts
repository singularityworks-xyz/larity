import type { ClaimRevision } from "../../commitment/types";
import type { Utterance } from "../../transcript/utterances/types";
import { type ClaimSpan, claimSpans } from "./claims";

export interface ClaimReference {
  claimIndex: number;
  text: string;
  utteranceId: string;
}

type ResolveSpeaker = (
  speaker: Utterance["speaker"]
) => Utterance["speaker"] | undefined;

interface UpdatedClaim {
  sessionId: string;
  speaker: Utterance["speaker"];
  text: string;
  timestamp: number;
  utteranceId: string;
}

interface RecordEntry extends ClaimReference {
  at: number;
  channel: number;
  duration: number;
  owner: string;
  retired: boolean;
  revision: number;
  speaker: Utterance["speaker"];
  startOffset: number;
}

const revisionCue =
  /\b(?:correction|I (?:meant|mean|retract|withdraw|take back|misspoke)|let me (?:correct|clarify|rephrase)|to (?:correct|clarify|revise)|instead of|no[, ]+wait|rather than|not (?:a |an )?(?:guarantee|promise|commitment)|(?:I|we) (?:can no longer|cannot|can't) (?:promise|guarantee|commit)|(?:change|revise|replace|correct|amend|retract|withdraw) (?:the|my|our|that|what)|(?:make|change) that|sorry[,]? (?:it's|that|make|we|\d)|actually(?=[, ])|mera matlab)\b|मेरा मतलब/iu;
const question = /\?\s*$/u;
const words = /[\p{L}\p{M}\p{N}]+/gu;
const stop = new Set(
  "a an i we give take to the this in be for by our as of that and with on you it is are will or change my meant from what was correction actually sorry would previous earlier mentioned about regarding correct not instead".split(
    " "
  )
);
const dimensions: [string, RegExp][] = [
  ["percent", /%|\bper\s*cent\b/iu],
  ["currency", /[$₹£€]|\b(?:usd|inr|gbp|eur|dollars?|rupees?)\b/iu],
  [
    "date",
    /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|may|june|july|august|september|october|november|december|tomorrow|today|yesterday|week|month)\b/iu,
  ],
  [
    "quantity",
    /\b\d+\s+(?:units?|items?|licenses?|seats?|copies|boxes|people|devices?|tickets?)\b/iu,
  ],
];

const explicitAmountReplacement =
  /\b\d+(?:[.,]\d+)?\s*(?:%|dollars?|usd|rupees?)?\s*,\s*not\s+(?:[$€£₹]\s*)?\d+(?:[.,]\d+)?/iu;

const standaloneRevisionCue =
  /^(?:correction|sorry(?:,? I misspoke)?|I misspoke|let me clarify)[,.:!]?$/iu;

export function revisionClauses(spans: ClaimSpan[]) {
  const clauses = new Set<number>();
  for (const span of spans) {
    if (
      !question.test(span.text) &&
      (revisionCue.test(span.text) || explicitAmountReplacement.test(span.text))
    ) {
      clauses.add(span.index);
      const next = spans[span.index + 1];
      if (
        standaloneRevisionCue.test(span.text) &&
        next &&
        !question.test(next.text)
      ) {
        clauses.add(next.index);
      }
    }
  }
  return clauses;
}

export function explicitRevision(text: string) {
  return revisionClauses(claimSpans(text)).size > 0;
}

function owner(turn: Utterance, speaker = turn.speaker) {
  const { userId, speakerId, confidence, type } = speaker;
  const id = userId || (type === "EXTERNAL" ? speakerId : undefined);
  if (
    !id ||
    speaker.nameDisputed ||
    !(confidence > 0 && confidence <= 1) ||
    turn.channel === undefined
  ) {
    return;
  }
  return JSON.stringify([
    turn.sessionId,
    turn.channel,
    type,
    userId ? "account" : "slot",
    id,
  ]);
}

export function sameCorrectionOwner(current: Utterance, prior: Utterance) {
  const key = owner(current);
  return !!key && key === owner(prior);
}

function tokens(text: string, lexical = text) {
  const keys = new Set<string>();
  for (const word of lexical.toLowerCase().match(words) ?? []) {
    if (!stop.has(word)) {
      keys.add(word);
    }
  }
  for (const [key, pattern] of dimensions) {
    if (pattern.test(text)) {
      keys.add(`#${key}`);
    }
  }
  return keys;
}

// A speaker may introduce and immediately repair a new term in one
// final. A unit match alone cannot move that edit to an older project.
// Only a restatement of the same addressed clause can nominate history.
const inlineRepair =
  /\b(?:i (?:mean|meant)|(?:make|change) that|no[, ]+wait|sorry|actually|correction)\b[\s.,;!:]+/iu;
// A number supplied as the replacement is not an address for the
// original. Preserve unit markers, project identifiers and cited old values.
const replacementValue =
  /\b(?:i (?:mean|meant)|(?:make|change) that|no[, ]+wait|sorry|actually|correction)\b[\s.,;!:]+(?:an?\s+)?(?:[$₹£€]\s*)?(\d+(?:[.,]\d+)*)/iu;
// A new value can match the unit of an unrelated offer. When the
// correction names its destination, require its material words in the
// earlier claim. This only vetoes candidates and never authorizes an edit.
const destination = /\bfor\s+(.+?)(?=\s+instead of\b|[,;.!?]|$)/iu;
export function matchesDestination(repair: string, original: string) {
  const value = replacementValue.exec(repair);
  if (!value) {
    return true;
  }
  const named = destination.exec(
    repair.slice(value.index + value[0].length)
  )?.[1];
  if (!named) {
    return true;
  }
  const prior = tokens(original);
  return [...tokens(named)].every((key) => prior.has(key));
}

const trailingSeparator = /[\s,;.!:]+$/u;
const normalizeAnchor = (text: string) =>
  text
    .toLowerCase()
    .trim()
    .replace(trailingSeparator, "")
    .replace(/\s+/gu, " ");
function repairAnchor(text: string) {
  // A provider can punctuate each hesitation separately. Skip empty
  // fragments and compare the terms immediately around the repair.
  const parts = text
    .split(inlineRepair)
    .map((p) => p.replace(trailingSeparator, "").trim())
    .filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    const anchor = claimSpans(parts[i - 1] ?? "").at(-1)?.text;
    const replacement = parts[i] ?? "";
    if (
      anchor &&
      dimensions.some(
        ([, pattern]) => pattern.test(anchor) && pattern.test(replacement)
      )
    ) {
      return normalizeAnchor(anchor);
    }
  }
}

function uniqueBest(scores: Map<RecordEntry, number>) {
  let best: RecordEntry | undefined;
  let highest = 0;
  for (const [claim, score] of scores) {
    if (score > highest) {
      best = claim;
      highest = score;
    } else if (score === highest) {
      best = undefined;
    }
  }
  return best;
}

// A meeting owns its own index. Do not retain Utterances or their embeddings.
// Lookup only narrows the candidate set; it cannot authorize a withdrawal.
export class ClaimIndex {
  private readonly updated = new Map<string, UpdatedClaim>();
  private readonly updatedByTerm = new Map<string, Set<string>>();
  private readonly turns = new Map<string, RecordEntry[]>();
  private readonly terms = new Map<string, Set<RecordEntry>>();

  private readonly resolve?: ResolveSpeaker;

  constructor(resolve?: ResolveSpeaker) {
    this.resolve = resolve;
  }

  // One account may span several slots. A later assignment can invalidate
  // either end of the correction without changing the other.
  private assigned(entry: RecordEntry, turn: Utterance) {
    if (!this.resolve) {
      return true;
    }
    return (
      owner(turn, this.resolve(entry.speaker) ?? entry.speaker) ===
        entry.owner &&
      owner(turn, this.resolve(turn.speaker) ?? turn.speaker) === entry.owner
    );
  }

  remember(turn: Utterance) {
    const identity = owner(turn);
    if (
      !identity ||
      turn.channel === undefined ||
      this.turns.has(turn.utteranceId)
    ) {
      return;
    }
    const { channel, duration, startOffset } = turn;
    const speaker = {
      ...turn.speaker,
      diarizationIndices: [...turn.speaker.diarizationIndices],
    };
    const entries = claimSpans(turn.text).map(({ text, index }) => ({
      owner: identity,
      speaker,
      revision: turn.revision ?? 0,
      at: turn.timestamp,
      channel,
      duration,
      startOffset,
      utteranceId: turn.utteranceId,
      claimIndex: index,
      text,
      retired: false,
    }));
    this.turns.set(turn.utteranceId, entries);

    for (const entry of entries) {
      for (const key of tokens(entry.text)) {
        const set = this.terms.get(key) ?? new Set<RecordEntry>();
        set.add(entry);
        this.terms.set(key, set);
      }
    }
  }
  candidates(turn: Utterance): ClaimReference[] {
    const identity = owner(turn);
    const spans = claimSpans(turn.text);
    const edits = revisionClauses(spans);
    if (!(identity && edits.size)) {
      return [];
    }
    const anchor = repairAnchor(turn.text);
    const result = new Set<RecordEntry>();
    for (const span of spans) {
      if (question.test(span.text)) {
        continue;
      }
      const scores = this.scores(span.text, identity, turn.timestamp);
      const best = uniqueBest(scores);
      if (
        best &&
        (!anchor || normalizeAnchor(best.text) === anchor) &&
        matchesDestination(span.text, best.text) &&
        this.assigned(best, turn)
      ) {
        result.add(best);
      }
      if (result.size >= 4) {
        break;
      }
    }
    return Array.from(result, ({ utteranceId, claimIndex, text }) => ({
      utteranceId,
      claimIndex,
      text,
    }));
  }
  private scores(text: string, identity: string, at: number) {
    const scores = new Map<RecordEntry, number>();
    const lexical = text.replace(
      replacementValue,
      (phrase: string, value: string) => phrase.slice(0, -value.length)
    );
    for (const key of tokens(text, lexical)) {
      const index = this.terms.get(key);
      if (!index) {
        continue;
      }
      for (const entry of index) {
        if (entry.retired || entry.at >= at || entry.owner !== identity) {
          continue;
        }
        scores.set(
          entry,
          (scores.get(entry) ?? 0) + (key.startsWith("#") ? 2 : 1)
        );
      }
    }
    return scores;
  }
  // Compare against the original clause addresses rather than the compacted
  // text left after previous withdrawals. A reused turn ID is insufficient.
  matchesSource(target: ClaimReference, turn: Utterance) {
    const entries = this.turns.get(target.utteranceId);
    const entry = entries?.[target.claimIndex];
    if (
      !(entries && entry) ||
      entry.text !== target.text ||
      entry.owner !== owner(turn)
    ) {
      return false;
    }
    const spans = claimSpans(turn.text);
    return (
      turn.utteranceId === entry.utteranceId &&
      (turn.revision ?? 0) === entry.revision &&
      turn.timestamp === entry.at &&
      turn.startOffset === entry.startOffset &&
      turn.duration === entry.duration &&
      turn.speaker.speakerId === entry.speaker.speakerId &&
      spans.length === entries.length &&
      spans.every((s, i) => s.text === entries[i]?.text)
    );
  }

  restoreTarget(
    utteranceId: string,
    claimIndex: number,
    turn: Utterance
  ): ClaimReference | undefined {
    return this.candidates(turn).find(
      (ref) => ref.utteranceId === utteranceId && ref.claimIndex === claimIndex
    );
  }

  // Retirement removes the target from search. Only a previously verified
  // link can retry, and both the correcting turn and ownership must still match.
  canRetry(target: ClaimReference, turn: Utterance) {
    const prior = this.turns.get(target.utteranceId)?.[target.claimIndex];
    const edit = this.turns.get(turn.utteranceId)?.[0];
    return !!(
      prior?.retired &&
      prior.text === target.text &&
      prior.owner === owner(turn) &&
      this.assigned(prior, turn) &&
      edit &&
      this.matchesSource(edit, turn)
    );
  }

  retire(target: ClaimReference) {
    const entry = this.turns.get(target.utteranceId)?.[target.claimIndex];
    if (!entry || entry.retired || entry.text !== target.text) {
      return false;
    }
    entry.retired = true;
    for (const term of tokens(entry.text)) {
      const set = this.terms.get(term);
      set?.delete(entry);
      if (!set?.size) {
        this.terms.delete(term);
      }
    }
    return true;
  }
  update(target: ClaimReference, turn: Utterance) {
    const { utteranceId, speaker, timestamp, text, sessionId } = turn;
    this.updated.set(utteranceId, {
      utteranceId,
      speaker,
      timestamp,
      text,
      sessionId,
    });
    for (const key of tokens(`${target.text} ${text}`)) {
      if (key.startsWith("#")) {
        continue;
      }
      const ids = this.updatedByTerm.get(key) ?? new Set<string>();
      ids.add(utteranceId);
      this.updatedByTerm.set(key, ids);
    }
  }

  related(turn: Utterance, alreadyIncluded: Utterance[]) {
    if (!this.updated.size) {
      return [];
    }
    const scores = new Map<string, number>();
    const seen = new Set(alreadyIncluded.map((t) => t.utteranceId));
    for (const key of tokens(turn.text)) {
      for (const id of this.updatedByTerm.get(key) ?? []) {
        if (!seen.has(id)) {
          scores.set(id, (scores.get(id) ?? 0) + 1);
        }
      }
    }
    const matches: UpdatedClaim[] = [];
    for (const [id] of [...scores].sort((a, b) => b[1] - a[1])) {
      const claim = this.updated.get(id);
      if (
        !claim ||
        claim.timestamp >= turn.timestamp ||
        claim.sessionId !== turn.sessionId
      ) {
        continue;
      }
      const text = this.activeText(id, claim.text);
      if (text) {
        matches.push({ ...claim, text });
      }
      if (matches.length >= 4) {
        break;
      }
    }
    return matches;
  }

  revision(id: string, turn: Utterance): ClaimRevision | undefined {
    const entries = this.turns.get(id);
    const first = entries?.[0];
    if (!(entries && first)) {
      return;
    }
    const { channel, duration, startOffset } = first;
    return {
      utteranceId: id,
      original: entries.map((e) => e.text).join(" "),
      remaining: this.activeText(id, ""),
      replacementId: turn.utteranceId,
      replacement: turn.text,
      channel,
      duration,
      startOffset,
    };
  }
  activeText(id: string, original: string) {
    const entries = this.turns.get(id);
    if (!entries?.some((e) => e.retired)) {
      return original;
    }
    return entries
      .filter((e) => !e.retired)
      .map((e) => e.text)
      .join(" ");
  }
  retired(id: string, claimIndex: number) {
    return this.turns.get(id)?.[claimIndex]?.retired ?? false;
  }
  close() {
    this.turns.clear();
    this.terms.clear();
    this.updated.clear();
    this.updatedByTerm.clear();
  }
}
