import { fixtureDigest, phraseTimes } from "./speech-fixture.js";

// Join by immutable first revision and exclusive capture sample. A local
// provider final can precede both the flush and the speaker's socket copy.
function unique(points, stage) {
  const matches = points.filter((p) => p.stage === stage);
  const at = matches[0]?.at;
  return matches.length === 1 && Number.isFinite(at) && at >= 0
    ? at
    : undefined;
}

function mergerWait(report, uid, flush, start) {
  const releases = report.marks.filter(
    (m) => m.uid === uid && m.stage === "merger_release"
  );
  const at = unique(releases, "merger_release");
  if (!(at >= flush && at <= start)) {
    return;
  }
  const { scheduledMs, timerMs, queueMs } = releases[0];
  if (
    ![scheduledMs, timerMs, queueMs].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    )
  ) {
    return;
  }
  // The timer and queue durations are rounded separately from the report clock.
  if (timerMs + queueMs <= at - flush + 2) {
    return { scheduledMs, timerMs, queueMs };
  }
}

export function measuredStages(report, uid, event, speechEndMs) {
  const turns = report.turns.filter((t) => t.uid === uid && t.revision === 1);
  const [turn] = turns;
  if (
    !report.marks ||
    turns.length !== 1 ||
    ![0, 1].includes(turn.ch) ||
    !(turn.durationMs > 0)
  ) {
    return;
  }
  const end = turn.startMs + turn.durationMs;
  const endSample = Math.round((end * 16_000) / 1000);
  const audio = report.marks.filter(
    (m) => m.ch === turn.ch && m.endSample === endSample
  );
  const analysis = report.marks.filter(
    (m) => m.uid === uid && m.revision === turn.revision
  );
  const confirmed = unique(audio, "confirmed");
  const flush = unique(audio, "flush");
  const start = unique(analysis, "start");
  const finish = unique(analysis, "finish");
  const stages = {};
  if (confirmed !== undefined) {
    stages.confirmationMs = confirmed - (speechEndMs ?? end);
  }
  if (flush >= confirmed) {
    stages.bufferMs = flush - confirmed;
  }
  if (start >= flush) {
    stages.preparationMs = start - flush;
    const merger = mergerWait(report, uid, flush, start);
    if (merger) {
      stages.merger = merger;
    }
  }
  if (finish >= start) {
    stages.decisionMs = finish - start;
    if (Number.isFinite(event?.at) && event.at >= finish) {
      stages.dispatchMs = event.at - finish;
    }
  }
  return stages;
}

function firstConfirmation(report, turn, landmark) {
  const end = Math.round((turn.startMs + turn.durationMs) * 16);
  const candidates = (report.marks ?? []).filter(
    (m) =>
      m.stage === "confirmed" &&
      m.ch === turn.ch &&
      m.endSample >= landmark &&
      m.endSample <= end
  );
  const first = Math.min(...candidates.map((m) => m.endSample));
  return unique(
    candidates.filter((m) => m.endSample === first),
    "confirmed"
  );
}

const states = new Set(["complete", "filtered", "unresolved", "recovered"]);
function phraseStage(report, clip, offset) {
  const landmark = (clip.first * 32 + offset) * 16;
  const matches = report.turns.filter(
    (t) =>
      t.revision === 1 &&
      t.ch === report.channel &&
      Math.round(t.startMs * 16) < landmark &&
      Math.round((t.startMs + t.durationMs) * 16) >= landmark
  );
  if (matches.length !== 1) {
    return {
      caseId: clip.id,
      state: matches.length ? "ambiguous_source" : "missing_source",
    };
  }
  const [turn] = matches;
  const result = {
    caseId: clip.id,
    state: states.has(turn.state) ? turn.state : "unknown",
  };
  if (Number.isSafeInteger(turn.attempt)) {
    result.attempts = turn.attempt;
  }
  const { confirmationMs, ...stages } =
    measuredStages(report, turn.uid, undefined, clip.phraseEndMs) ?? {};
  const first = firstConfirmation(report, turn, landmark) - clip.phraseEndMs;
  if (first >= 0 && first <= confirmationMs) {
    result.firstFinalMs = first;
    result.additionalSpeechWaitMs = confirmationMs - first;
  }
  if (stages.decisionMs !== undefined) {
    const finish = unique(
      report.marks.filter((m) => m.uid === turn.uid && m.revision === 1),
      "finish"
    );
    const start = finish - stages.decisionMs;
    if (start >= clip.phraseEndMs) {
      result.decisionFinishedMs = finish - clip.phraseEndMs;
    } else {
      stages.decisionMs = undefined;
    }
  }
  return { ...result, ...stages };
}

// A final reaching the landmark may still lack sufficient semantic evidence.
export function phraseStages(report) {
  if (report.digest !== fixtureDigest) {
    return [];
  }
  const rows = [];
  for (const clip of report.cases) {
    const offset = phraseTimes.get(clip.id)?.[0];
    if (
      offset !== undefined &&
      Number.isSafeInteger(clip.first) &&
      Number.isFinite(clip.phraseEndMs)
    ) {
      rows.push(phraseStage(report, clip, offset));
    }
  }
  return rows;
}
