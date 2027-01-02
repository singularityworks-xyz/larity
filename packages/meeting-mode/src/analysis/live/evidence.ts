import type { Commitment } from "../../commitment/types";
import type {
  Constraint,
  PreloadedContextPayload,
} from "../../constraint/types";
import type {
  SpeakerIdentity,
  Utterance,
} from "../../transcript/utterances/types";
import { incrementCounter } from "../metrics";
import type { Tier3Result, Tier4Context, Tier4Response } from "../types";
import type { ClaimReference } from "./claim-index";
import { type ClaimSpan, claimSpans } from "./claims";
import type { LiveAnalysis } from "./live-analyzer";
import type { LiveRevisions } from "./revisions";

export function withEvidenceCoverage(
  analysis: LiveAnalysis,
  context: Tier4Context,
  grouped = true
): LiveAnalysis {
  return grouped &&
    context.memoryStatus === "unavailable" &&
    context.matchedHistoricalItems.length > 0
    ? { ...analysis, incomplete: true, corrections: undefined }
    : analysis;
}

const historyChars = 4800;

export function recentEvidence(history: Utterance[]) {
  let start = history.length;
  let chars = 0;
  for (const utterance of history.slice(-48).reverse()) {
    if (
      start < history.length &&
      chars + utterance.text.length > historyChars
    ) {
      break;
    }
    start--;
    chars += utterance.text.length;
  }
  return history.slice(start);
}

export function activeConstraints(
  constraints: readonly Constraint[],
  turn: Utterance,
  recent: Utterance[],
  revisions: LiveRevisions
) {
  const knownPrior = new Set(recent.map((item) => item.utteranceId));
  return constraints.filter((constraint) => {
    if (constraint.source === "preloaded") {
      return true;
    }
    const id = constraint.utteranceId;
    if (!id || id === turn.utteranceId) {
      return false;
    }
    const prior =
      constraint.utteranceTimestamp === undefined
        ? knownPrior.has(id)
        : constraint.utteranceTimestamp < turn.timestamp || knownPrior.has(id);
    return (
      prior && revisions.activeText(id, constraint.value) === constraint.value
    );
  });
}

export function activeCommitments(
  ledger: readonly Commitment[],
  turn: Utterance,
  revisions: LiveRevisions
) {
  return ledger.filter(
    (c) =>
      c.utteranceId !== turn.utteranceId &&
      c.status !== "superseded" &&
      c.status !== "contradicted" &&
      c.timestamp <= turn.timestamp &&
      revisions.activeText(c.utteranceId, c.statement) === c.statement
  );
}

const ignored = new Set([
  "the",
  "and",
  "for",
  "with",
  "will",
  "that",
  "this",
  "can",
  "are",
  "was",
  "not",
]);
function terms(text: string) {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu))].filter(
    (word) => word.length >= 3 && !ignored.has(word)
  );
}

function rankEvidence<T>(
  items: readonly T[],
  query: string,
  text: (item: T) => string,
  date: (item: T) => number,
  id: (item: T) => string
) {
  const queryTerms = new Set(terms(query));
  return items
    .map((item) => ({
      item,
      score: terms(text(item)).filter((word) => queryTerms.has(word)).length,
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        date(b.item) - date(a.item) ||
        id(a.item).localeCompare(id(b.item))
    );
}

export function directCommitments(
  ledger: readonly Commitment[],
  history: Utterance[],
  query: string,
  existing: readonly Commitment[] = []
) {
  const visible = recentEvidence(history);
  const byId = new Map(visible.map((u) => [u.utteranceId, u]));
  const included = new Set(existing.map((item) => item.id));
  let budget =
    Math.min(
      640,
      historyChars - visible.reduce((total, u) => total + u.text.length, 0)
    ) - existing.reduce((total, item) => total + item.statement.length, 0);
  const commitments: Commitment[] = [];
  let complete = true;
  for (const { item } of rankEvidence(
    ledger,
    query,
    (entry) => entry.statement,
    (entry) => entry.timestamp,
    (entry) => entry.id
  )) {
    if (included.has(item.id)) {
      continue;
    }
    const prior = byId.get(item.utteranceId);
    if (
      prior?.text === item.statement &&
      prior.speaker.speakerId === item.speaker.speakerId &&
      prior.speaker.userId === item.speaker.userId
    ) {
      continue;
    }
    if (
      prior ||
      existing.length + commitments.length >= 3 ||
      item.statement.length > budget
    ) {
      complete = false;
      continue;
    }
    budget -= item.statement.length;
    commitments.push(item);
  }
  return { commitments, complete };
}

export function preloadedEvidence(
  payload: PreloadedContextPayload,
  turn: Utterance
): Tier3Result["memoryMatches"] {
  return rankEvidence(
    [...payload.priorCommitments, ...payload.knownConstraints],
    turn.text,
    (item) => item.content,
    (item) => item.createdAt,
    (item) => item.id
  )
    .filter(({ score, item }) => score > 0 && item.content.length <= 640)
    .slice(0, 2)
    .map(({ item }) => ({
      type: "important_point",
      id: item.id,
      item: item.content,
      score: 0,
      meetingDate: Number.isFinite(item.createdAt)
        ? new Date(item.createdAt).toISOString()
        : undefined,
    }));
}

// A claim can depend on neighboring fragments in its sentence. Keep
// independent sentences eligible when another obligation is corrected.
const terminal = /[.!?।]$/u;
function sentence(spans: ClaimSpan[], index: number) {
  let first = index;
  let last = index;
  while (first > 0 && !terminal.test(spans[first - 1]?.text ?? "")) {
    first--;
  }
  while (last + 1 < spans.length && !terminal.test(spans[last]?.text ?? "")) {
    last++;
  }
  return spans
    .slice(first, last + 1)
    .map((s) => s.text)
    .join(" ");
}

// The cited index refers to the active text at inference time. A previous
// correction can already have shifted it relative to the original transcript.
function stillCited(before: string, after: string, index: number) {
  if (before === after) {
    return true;
  }
  const original = claimSpans(before);
  const cited = original[index];
  if (
    !cited ||
    original.some((c) => c.index !== index && c.text === cited.text)
  ) {
    return false;
  }
  const active = claimSpans(after);
  const matches = active.filter((c) => c.text === cited.text);
  const [match] = matches;
  return (
    !!match &&
    matches.length === 1 &&
    sentence(original, index) === sentence(active, match.index)
  );
}

function sameVoice(
  a: SpeakerIdentity,
  b: SpeakerIdentity,
  requireAttribution = true
) {
  return (
    a.type === b.type &&
    a.userId === b.userId &&
    a.speakerId === b.speakerId &&
    a.isCurrentUser === b.isCurrentUser &&
    Boolean(a.isHost) === Boolean(b.isHost) &&
    Boolean(a.confidence > 0) === Boolean(b.confidence > 0) &&
    Boolean(a.nameDisputed) === Boolean(b.nameDisputed) &&
    (!requireAttribution || (b.confidence > 0 && !b.nameDisputed))
  );
}

function sameSource(
  before: Utterance,
  after: Utterance,
  requireAttribution = true
) {
  return (
    (before.revision ?? 0) === (after.revision ?? 0) &&
    before.channel === after.channel &&
    before.timestamp === after.timestamp &&
    before.duration === after.duration &&
    before.startOffset === after.startOffset &&
    before.speaker.diarizationIndices.length ===
      after.speaker.diarizationIndices.length &&
    before.speaker.diarizationIndices.every(
      (value, i) => value === after.speaker.diarizationIndices[i]
    ) &&
    sameVoice(before.speaker, after.speaker, requireAttribution)
  );
}

export type EvidenceCheck = (
  turn: Utterance,
  risk?: Tier4Response | "quiet",
  targets?: ClaimReference[]
) => boolean;

interface LiveSources {
  commitments: () => readonly Commitment[];
  constraints: () => readonly Constraint[];
  latest: () => Utterance[];
  liveTrigger?: Utterance;
  resolve: (turn: Utterance) => Utterance;
  speaker: (speaker: SpeakerIdentity) => SpeakerIdentity;
}

// Ledger objects can change in place while the provider request is outstanding.
function ledgerCheck(
  context: Tier4Context,
  revisions: LiveRevisions,
  sources: LiveSources
) {
  const checks = new Map<string, () => boolean>();
  for (const { commitment } of context.matchedCommitments) {
    const { id, utteranceId, statement, status } = commitment;
    const owner = { ...commitment.speaker };
    checks.set(`commitment:${id}`, () => {
      const current = sources.commitments().find((c) => c.id === id);
      return (
        !!current &&
        current.status === status &&
        status !== "superseded" &&
        status !== "contradicted" &&
        current.utteranceId === utteranceId &&
        current.statement === statement &&
        sameVoice(owner, sources.speaker(current.speaker)) &&
        revisions.activeText(utteranceId, statement) === statement
      );
    });
  }
  for (const {
    id,
    value,
    speaker,
    utteranceId,
    source,
  } of context.relevantConstraints) {
    if (!speaker) {
      continue;
    }
    const owner = { ...speaker };
    checks.set(`constraint:${id}`, () => {
      const current = sources.constraints().find((c) => c.id === id);
      return (
        !!current?.speaker &&
        current.source === source &&
        current.value === value &&
        current.utteranceId === utteranceId &&
        sameVoice(owner, sources.speaker(current.speaker)) &&
        (!utteranceId ||
          source === "preloaded" ||
          revisions.activeText(utteranceId, value) === value)
      );
    });
  }
  for (const { utteranceId, text, speaker } of context.revisedClaims ?? []) {
    const owner = { ...speaker };
    checks.set(
      `revised:${utteranceId}`,
      () =>
        sameVoice(owner, sources.speaker(speaker)) &&
        revisions.activeText(utteranceId, text) === text
    );
  }
  return (id: string) => checks.get(id)?.() ?? false;
}

// A shared content warning or quiet decision may use an unchanged
// unidentified voice. Claims about a person still require attribution.
function needsAttribution(risk: Tier4Response | "quiet" | undefined) {
  if (risk === "quiet") {
    return false;
  }
  return (
    !risk ||
    risk.evidenceClause !== undefined ||
    risk.routing === "personal" ||
    risk.alertType === "pressure_detected"
  );
}

export function staleSilence(
  analysis: LiveAnalysis,
  risks: Tier4Response[],
  turn: Utterance,
  check: EvidenceCheck
) {
  if (analysis.recheckSilence && !risks.length && !check(turn, "quiet")) {
    incrementCounter("pipeline.stale_silence_total");
    return true;
  }
  return false;
}

function requiresSourceCheck(r?: Tier4Response) {
  return !r || r.evidenceClause !== undefined || r.recheckTrigger;
}

function matchesTrigger(
  trigger: Utterance,
  current: Utterance,
  requireAttribution: boolean
) {
  return (
    trigger.text === current.text &&
    sameSource(trigger, current, requireAttribution)
  );
}

function sameTurnComparison(
  risk: Tier4Response,
  original: string,
  active: string,
  prior: number
) {
  return (
    risk.alertType === "self_contradiction" &&
    risk.claimIndex !== undefined &&
    prior < risk.claimIndex &&
    stillCited(original, active, prior) &&
    stillCited(original, active, risk.claimIndex)
  );
}

export function comparisonCheck(
  context: Tier4Context,
  revisions: LiveRevisions,
  sources: LiveSources
): EvidenceCheck {
  const history = context.recentUtterances;
  const valid = ledgerCheck(context, revisions, sources);
  const { latest, resolve } = sources;
  return (trigger, nomination, targets) => {
    const r = nomination === "quiet" ? undefined : nomination;
    if (!requiresSourceCheck(r)) {
      return true;
    }
    const turns = new Map(
      latest()
        .filter((u) => u.sessionId === trigger.sessionId)
        .map((u) => [u.utteranceId, u])
    );
    const current = resolve(
      turns.get(trigger.utteranceId) ?? sources.liveTrigger ?? trigger
    );
    const requireAttribution = needsAttribution(nomination);
    if (!matchesTrigger(trigger, current, requireAttribution)) {
      return false;
    }
    if (
      targets?.some((target) => {
        const source = turns.get(target.utteranceId);
        // Older obligations can outlive recent history. The claim index still
        // validates the retained evidence and current owner at withdrawal.
        return (
          source && !revisions.claims.matchesSource(target, resolve(source))
        );
      })
    ) {
      return false;
    }
    const checkHistory = (evidenceId: string, clause?: number) => {
      const id = evidenceId.slice("utterance:".length);
      const prior = history.findLast(
        (u) => u.utteranceId === id && u.sessionId === trigger.sessionId
      );
      if (!prior) {
        return false;
      }
      const fresh = resolve(turns.get(id) ?? prior);
      if (!sameSource(prior, fresh)) {
        return false;
      }
      const active = revisions.activeText(id, fresh.text);
      return clause === undefined
        ? active === prior.text
        : stillCited(prior.text, active, clause);
    };
    if (
      r?.assuranceEvidenceId &&
      !checkHistory(r.assuranceEvidenceId, r.assuranceClause)
    ) {
      return false;
    }
    if (r?.evidenceClause === undefined) {
      return true;
    }
    const evidenceId = r.evidenceId;
    if (!evidenceId) {
      return false;
    }
    if (evidenceId === `utterance:${trigger.utteranceId}`) {
      const active = revisions.activeText(trigger.utteranceId, current.text);
      return sameTurnComparison(r, trigger.text, active, r.evidenceClause);
    }
    return evidenceId.startsWith("utterance:")
      ? checkHistory(evidenceId, r.evidenceClause)
      : valid(evidenceId);
  };
}

export function recheckComparisons(
  analysis: LiveAnalysis,
  turn: Utterance,
  check: EvidenceCheck
): LiveAnalysis {
  const risks =
    analysis.responses ?? (analysis.response ? [analysis.response] : []);
  if (
    staleSilence(analysis, risks, turn, check) ||
    ((analysis.corrections?.length || analysis.correctedUtteranceId) &&
      !check(turn, undefined, analysis.corrections))
  ) {
    return {
      ...analysis,
      response: null,
      responses: [],
      incomplete: true,
      corrections: undefined,
      correctedUtteranceId: undefined,
      retryClaims: undefined,
    };
  }
  const stale: Tier4Response[] = [];
  const responses = risks.filter((r) => {
    if (check(turn, r)) {
      return true;
    }
    stale.push(r);
    return false;
  });
  if (responses.length === risks.length) {
    return analysis;
  }
  incrementCounter("pipeline.live_stale_comparison_total");
  return {
    ...analysis,
    decisionTrace: analysis.decisionTrace?.map((item) =>
      item.status === "validated" &&
      stale.some(
        (r) =>
          r.alertType === item.kind &&
          r.claimIndex === item.claim &&
          r.evidenceClause === item.priorClause
      )
        ? { ...item, status: "stale" }
        : item
    ),
    responses,
    response: responses[0] ?? null,
    incomplete: true,
    retryClaims:
      analysis.incomplete ||
      analysis.corrections?.length ||
      analysis.correctedUtteranceId
        ? undefined
        : stale.flatMap((r) =>
            r.claimIndex === undefined || r.alertType === "none"
              ? []
              : [
                  {
                    claimIndex: r.claimIndex,
                    category: r.alertType,
                    targetUserId: r.targetUserId,
                  },
                ]
          ),
    corrections: undefined,
    correctedUtteranceId: undefined,
  };
}
