import { measuredStages } from "./replay-stages.js";
import { scoreLive } from "./score.js";
import { distribution } from "./soak-metrics.js";

// A live turn may merge multiple finals. Match the final sample on its
// channel, never a similar phrase or a neighboring turn's arrival time.
function finalFor(report, uid) {
  const turns = report.turns.filter((u) => u.uid === uid);
  const [turn] = turns;
  if (!(turn && [0, 1].includes(turn.ch) && turn.durationMs > 0)) {
    return;
  }
  if (
    turns.some(
      (other) =>
        other.ch !== turn.ch ||
        other.startMs !== turn.startMs ||
        other.durationMs !== turn.durationMs
    )
  ) {
    return;
  }
  const end = turn.startMs + turn.durationMs;
  const finals = report.stt?.filter(
    (s) =>
      s.ch === turn.ch &&
      s.duration > 0 &&
      Math.round(s.offset * 1000) < end &&
      Math.abs(Math.round((s.offset + s.duration) * 1000) - end) <= 1
  );
  return finals?.length === 1 ? finals[0].at : undefined;
}

// These overlap the trace-derived estimates. Delivery includes waiting
// for acknowledgments and classification runs alongside the decision.
function observations(trace) {
  const fields = {
    queueMs: trace.ms?.queue,
    classificationMs: trace.ms?.tier2,
    deliveryMs: trace.ms?.delivery,
    decisionRequestMs: trace.ms?.decisionRequest,
    validationMs: trace.ms?.validation,
    decisionInputTokens: trace.decisionTokens?.input,
    decisionOutputTokens: trace.decisionTokens?.output,
  };
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => Number.isFinite(value) && value >= 0)
      .map(([key, value]) => [key, Math.round(value)])
  );
}

function breakdown(report, event, delay) {
  const finalAt = finalFor(report, event.uid);
  const traces = report.traces.filter((t) => t.uid === event.uid);
  const [trace] = traces;
  if (
    traces.length !== 1 ||
    !trace.invoked ||
    !trace.surfaced ||
    trace.dropped
  ) {
    return;
  }
  const { analysis, retrieval, total } = trace.ms ?? {};
  if (
    ![event.at, finalAt, trace.at, analysis, retrieval, total].every(
      (n) => Number.isFinite(n) && n >= 0
    ) ||
    total + 1 < analysis + retrieval
  ) {
    return;
  }
  // The trace arrives after ordered enrichment. Estimate start by backing
  // out the entire evaluation. Trace transport can skew the two estimates.
  const start = trace.at - total;
  const decisionMs = Math.round(analysis);
  const retrievalMs = Math.round(retrieval);
  return {
    ...observations(trace),
    speechToFinalMs: finalAt - (event.renderMs - delay),
    estimatedWaitMs: start - finalAt,
    retrievalMs,
    decisionMs,
    estimatedDispatchMs: event.at - start - retrievalMs - decisionMs,
    socketToDisplayMs: event.renderMs - event.at,
    traceAfterSocketMs: trace.at - event.at,
  };
}

// The scorer chooses the last required viewer's first credited display.
// Emit only the fixture identifier, repetition and numeric timings.
export function timedScore(reports, rows) {
  const samples = [];
  const matches = new Map();
  const score = scoreLive(
    rows,
    (render, displayMs) => {
      const index = Number(render.session);
      const report = reports[index];
      const event = report.events[render.eventIndex];
      samples.push({
        run: index + 1,
        caseId: render.claim,
        displayMs,
        ...breakdown(report, event, displayMs),
      });
    },
    matches
  );
  const recipients = rows.flatMap((row, i) =>
    row.expected.map((risk) =>
      recipientTiming(reports[i], row, risk, matches.get(risk), i + 1)
    )
  );
  const complete = samples.filter((s) => s.decisionMs !== undefined);
  const stages = {};
  for (const key of new Set(
    complete.flatMap((sample) => Object.keys(sample))
  )) {
    if (key.endsWith("Ms")) {
      stages[key] = distribution(complete.map((s) => s[key]));
    }
  }
  return {
    score,
    timing: {
      recipients,
      samples,
      missing: samples.length - complete.length,
      stages,
    },
  };
}

function missingOutcome(state, traces) {
  if (state !== "complete") {
    return ["filtered", "unresolved", "recovered"].includes(state)
      ? state
      : "unaccounted";
  }
  if (!traces.length) {
    return "missing_trace";
  }
  if (traces.length !== 1) {
    return "ambiguous_trace";
  }
  const [trace] = traces;
  if (trace.dropped) {
    return "dropped";
  }
  if (trace.incomplete) {
    return "incomplete";
  }
  if (trace.invoked === false) {
    return "not_invoked";
  }
  if (trace.surfaced === false) {
    return "no_alert";
  }
  return trace.surfaced ? "missing_receipt" : "unknown";
}

function receiptOutcome(match, risk, receipt, event) {
  if (match?.credited) {
    return event.renderMs - risk.speechEndMs >= 2000 ? "late" : "on_time";
  }
  if (event.wrongRecipient || event.wrongSession) {
    return "routing";
  }
  if (event.category !== risk.category || receipt.ruleId !== risk.ruleId) {
    return "mismatch";
  }
  if (!receipt.valid) {
    return event.renderMs == null ? "missing_paint" : "invalid_clock";
  }
  if (!match) {
    return "duplicate_or_ineligible";
  }
  if (match.render.recovered) {
    return "recovered";
  }
  return event.renderMs < risk.speechEndMs ? "early" : "unsupported";
}

function recipientTiming(report, row, risk, match, run) {
  const base = { run, caseId: risk.claim, recipient: risk.recipient };
  const receipts = row.receipts.filter(({ eventIndex }) => {
    const e = report.events[eventIndex];
    return (
      e.viewer === risk.recipient && row.sources.get(e.uid)?.id === risk.claim
    );
  });
  if (!match && receipts.length > 1) {
    return { ...base, outcome: "ambiguous_receipt" };
  }
  const receipt = match
    ? receipts.find((r) => r.eventIndex === match.render.eventIndex)
    : receipts[0];
  const event = receipt && report.events[receipt.eventIndex];
  const sources = [...row.sources].filter(([uid, s]) =>
    event ? uid === event.uid : s.id === risk.claim
  );
  if (sources.length !== 1) {
    return {
      ...base,
      outcome: sources.length ? "ambiguous_source" : "missing_source",
    };
  }
  const [[uid, source]] = sources;
  const traces = report.traces.filter((t) => t.uid === uid);
  const finalAt = finalFor(report, uid);
  const result = {
    ...base,
    measured: measuredStages(report, uid, event, risk.speechEndMs),
    outcome: event
      ? receiptOutcome(match, risk, receipt, event)
      : missingOutcome(source.state, traces),
  };
  if (Number.isFinite(finalAt) && finalAt >= 0) {
    result.speechToFinalMs = finalAt - risk.speechEndMs;
  }
  if (traces.length === 1) {
    const [t] = traces;
    Object.assign(result, observations(t));
    if (t.invoked && Number.isFinite(t.ms?.analysis) && t.ms.analysis >= 0) {
      result.decisionMs = Math.round(t.ms.analysis);
    }
  }
  if (Number.isFinite(event?.at) && event.at >= 0) {
    result.socketMs = event.at - risk.speechEndMs;
  }
  if (receipt?.valid) {
    result.displayMs = event.renderMs - risk.speechEndMs;
    result.socketToDisplayMs = event.renderMs - event.at;
  }
  return result;
}
