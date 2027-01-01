import { incrementCounter } from "../metrics";
import type {
  ReviewedRisk,
  Tier2Input,
  Tier4Context,
  Tier4Response,
} from "../types";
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

export async function reviewDecision(
  analyzer: LiveAnalyzer,
  context: Tier4Context,
  input: Tier2Input,
  signal: AbortSignal,
  onRequest?: (analysis: LiveAnalysis) => void
): Promise<LiveAnalysis> {
  const pages = [
    context.relevantConstraints,
    ...(context.deferredGuardrails ?? []),
  ];
  const responses: Tier4Response[] = [];
  const result: LiveAnalysis = {
    classification: null,
    response: null,
    promptTokens: 0,
    completionTokens: 0,
    incomplete: true,
  };
  let page = 0;
  let reviewed: ReviewedRisk[] | undefined;
  let corrections: LiveAnalysis["corrections"];
  for (let i = 0; i < maxRequests && !signal.aborted; i++) {
    const relevantConstraints = pages[page];
    if (!relevantConstraints) {
      break;
    }
    const decision = await analyzer.analyze(
      {
        ...context,
        relevantConstraints,
        reviewed,
        deferredGuardrails: undefined,
        correctionCandidates:
          page === 0 ? context.correctionCandidates : undefined,
      },
      input,
      signal
    );
    if (decision.recheckSilence) {
      result.recheckSilence = true;
    }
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
        return result;
      }
      continue;
    }
    if (page === 0) {
      corrections = decision.corrections;
    }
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
  return result;
}
