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
  const score = scoreLive(rows, (render, displayMs) => {
    const index = Number(render.session);
    const report = reports[index];
    const event = report.events[render.eventIndex];
    samples.push({
      run: index + 1,
      caseId: render.claim,
      displayMs,
      ...breakdown(report, event, displayMs),
    });
  });
  const complete = samples.filter((s) => s.decisionMs !== undefined);
  const stages = {};
  for (const key of Object.keys(complete[0] ?? {})) {
    if (key.endsWith("Ms")) {
      stages[key] = distribution(complete.map((s) => s[key]));
    }
  }
  return {
    score,
    timing: { samples, missing: samples.length - complete.length, stages },
  };
}
