// Join by immutable first revision and exclusive capture sample. A local
// provider final can precede both the flush and the speaker's socket copy.
function unique(points, stage) {
  const matches = points.filter((p) => p.stage === stage);
  const at = matches[0]?.at;
  return matches.length === 1 && Number.isFinite(at) && at >= 0
    ? at
    : undefined;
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
  }
  if (finish >= start) {
    stages.decisionMs = finish - start;
    if (Number.isFinite(event?.at) && event.at >= finish) {
      stages.dispatchMs = event.at - finish;
    }
  }
  return stages;
}
