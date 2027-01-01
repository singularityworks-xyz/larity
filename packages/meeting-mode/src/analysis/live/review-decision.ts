import { createHash } from "node:crypto";
import { speechSource } from "../../transcript/utterances/source";
import { incrementCounter } from "../metrics";
import type {
  ReviewedRisk,
  Tier2Input,
  Tier4Context,
  Tier4Response,
} from "../types";
import { type ReviewProgress, reviewProgressSchema } from "./checkpoints";
import { withEvidenceCoverage } from "./evidence";
import type { LiveAnalysis, LiveAnalyzer } from "./live-analyzer";
import { distinctRisks } from "./risk-batch";

// Per attempt. Keep the live lane at one request. Never hide a partial page
// behind a successful checkpoint if a model repeats itself or exceeds this cap.
const maxRequests = 6;

// Preserve context for interpretation. A retry may neither expand the
// approved audience nor reinterpret another clause as a new interruption.
export function scopedResponses(
  risks: Tier4Response[],
  scope: LiveAnalysis["retryClaims"]
) {
  if (!scope) {
    return risks;
  }
  const matches = risks.filter((r) =>
    scope.some(
      (s) =>
        s.claimIndex === r.claimIndex &&
        s.category === r.alertType &&
        s.targetUserId === r.targetUserId
    )
  );
  // An empty decision can legitimately abstain. An answer about another
  // recipient is not evidence that the requested comparison was reviewed.
  if (
    scope.some((s) =>
      risks.some(
        (r) =>
          r.claimIndex === s.claimIndex &&
          r.alertType === s.category &&
          r.targetUserId !== s.targetUserId
      )
    )
  ) {
    return;
  }
  if (risks.length && !matches.length) {
    return;
  }
  return matches;
}

function collect(
  responses: Tier4Response[],
  result: LiveAnalysis,
  additional: boolean
) {
  for (const risk of result.responses ??
    (result.response ? [result.response] : [])) {
    // Supplemental pages change only the guardrails. They cannot introduce
    // an unrelated risk or authorize a change to an earlier commitment.
    if (additional && !risk.guardrail) {
      continue;
    }
    responses.push(risk);
  }
}

function nextPage(
  previous: ReviewedRisk[] | undefined,
  more: ReviewedRisk[] | undefined
) {
  if (!more) {
    return;
  }
  const reviewed = previous ?? [];
  const seen = new Set(reviewed.map((item) => JSON.stringify(item)));
  const next = more.filter((item) => !seen.has(JSON.stringify(item)));
  if (!next.length) {
    return;
  }
  return [...reviewed, ...next];
}

function complete(
  usage: LiveAnalysis,
  responses: Tier4Response[],
  corrections: LiveAnalysis["corrections"]
) {
  const all = distinctRisks(responses);
  return {
    ...usage,
    response: all[0] ?? null,
    responses: all,
    corrections,
    incomplete: false,
  };
}

function recordReviewTrace(page: number, trace: LiveAnalysis["followUpTrace"]) {
  // Background requests have no live display trace. Supplemental guardrail
  // pages cannot introduce follow-ups, so exclude them from this count.
  if (page === 0 && trace) {
    const status = trace.gate === "blocked" ? "blocked" : trace.result;
    incrementCounter(`pipeline.review_follow_up_${status}_requests_total`);
  }
}

function contextKey(context: Tier4Context) {
  // Include indexed source proofs and constraints, while excluding derived
  // vectors, request promises and unused rank scores that can change at restart.
  const json = JSON.stringify(context, (key, value) => {
    if (
      ["embedding", "embeddingPromise", "similarity", "speakerStates"].includes(
        key
      )
    ) {
      return;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    return Object.fromEntries([
      ...Object.entries(value).sort(([a], [b]) => (a < b ? -1 : Number(a > b))),
      ["wordProof", value[speechSource]],
    ]);
  });
  return createHash("sha256").update(json).digest("hex");
}

function extendProgress(
  context: string | undefined,
  page: number,
  responses: Tier4Response[],
  corrections: LiveAnalysis["corrections"],
  recheckSilence: boolean | undefined
) {
  if (!(context && page)) {
    return;
  }
  const progress = reviewProgressSchema.safeParse({
    context,
    page,
    responses: distinctRisks(responses),
    corrections: corrections ?? [],
    recheckSilence,
  });
  return progress.success ? progress.data : undefined;
}

const emptyProgress = { page: 0, responses: [], recheckSilence: undefined };

function matchingProgress(
  progress: ReviewProgress | undefined,
  key: string | undefined,
  pages: number
) {
  return progress?.context === key && progress && progress.page < pages
    ? progress
    : undefined;
}

function restoreCorrections(
  progress: ReviewProgress | undefined,
  candidates: LiveAnalysis["corrections"]
) {
  return candidates?.filter((candidate) =>
    progress?.corrections.some(
      (stored) =>
        stored.utteranceId === candidate.utteranceId &&
        stored.claimIndex === candidate.claimIndex
    )
  );
}

export async function reviewDecision(
  analyzer: LiveAnalyzer,
  context: Tier4Context,
  input: Tier2Input,
  signal: AbortSignal,
  onRequest?: (analysis: LiveAnalysis) => void,
  progress?: ReviewProgress
): Promise<LiveAnalysis> {
  const pages = [
    context.relevantConstraints,
    ...(context.deferredGuardrails ?? []),
  ];
  const key = pages.length > 1 ? contextKey(context) : undefined;
  const start = matchingProgress(progress, key, pages.length);
  const {
    page: firstPage,
    responses: saved,
    recheckSilence,
  } = start ?? emptyProgress;
  const responses: Tier4Response[] = [...saved];
  const result: LiveAnalysis = {
    classification: null,
    response: null,
    promptTokens: 0,
    completionTokens: 0,
    incomplete: true,
  };
  let page = firstPage;
  let completeCount = responses.length;
  result.recheckSilence = recheckSilence;
  let reviewed: ReviewedRisk[] | undefined;
  let corrections = restoreCorrections(start, context.correctionCandidates);
  for (let i = 0; i < maxRequests && !signal.aborted; i++) {
    const decision = await analyzer.analyze(
      {
        ...context,
        relevantConstraints: pages[page] ?? [],
        reviewed,
        deferredGuardrails: undefined,
        correctionCandidates:
          page === 0 ? context.correctionCandidates : undefined,
      },
      input,
      signal
    );
    result.recheckSilence ||= decision.recheckSilence;
    onRequest?.(decision);
    recordReviewTrace(page, decision.followUpTrace);
    result.promptTokens += decision.promptTokens;
    result.completionTokens += decision.completionTokens;
    if (signal.aborted) {
      return result;
    }
    collect(responses, decision, page > 0);
    if (decision.incomplete) {
      reviewed = nextPage(reviewed, decision.more);
      if (!reviewed) {
        break;
      }
      continue;
    }
    if (page === 0) {
      corrections = decision.corrections;
    }
    completeCount = responses.length;
    page++;
    if (page === pages.length) {
      return withEvidenceCoverage(
        complete(result, responses, corrections),
        context
      );
    }
    reviewed = undefined;
  }
  incrementCounter("pipeline.recovery_request_limit_total");
  return {
    ...result,
    reviewProgress: extendProgress(
      key,
      page,
      responses.slice(0, completeCount),
      corrections,
      result.recheckSilence
    ),
  };
}
