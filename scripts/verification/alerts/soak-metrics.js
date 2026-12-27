export function turnsAt(id, second) {
  if (id % 4 === 0) {
    return 1;
  }
  if (id % 4 === 1) {
    return second % 2 === 0 ? 1 : 0;
  }
  if (id % 4 === 2) {
    return second % 3 === 0 ? 1 : 0;
  }
  return second % 45 === 7 ? 5 : 1;
}

export function distribution(values) {
  const a = values.filter(Number.isFinite).sort((l, r) => l - r);
  if (!a.length) {
    return null;
  }
  const quantile = (f) => Math.round(a[Math.ceil(a.length * f) - 1]);
  return { median: quantile(0.5), p95: quantile(0.95), max: quantile(1) };
}

export function summarize(rows, render = false) {
  const risks = rows.filter((r) => r.expected);
  const sent = risks.filter((r) => Number.isFinite(r.sentMs));
  const live = sent.filter((r) => !r.recovered);
  const recovered = sent.filter((r) => r.recovered);
  const displayed = live.filter((r) => Number.isFinite(r.displayMs));
  return {
    turns: rows.length,
    unaccounted: rows.filter(
      (r) =>
        !["complete", "filtered", "recovered", "unresolved"].includes(r.state)
    ).length,
    unresolved: rows.filter((r) => r.state === "unresolved").length,
    analyzedLate: rows.filter((r) => r.state === "recovered").length,
    expected: risks.length,
    live: live.length,
    recovered: recovered.length,
    missing: risks.length - sent.length,
    livePublishMs: distribution(live.map((r) => r.sentMs)),
    allPublishMs: distribution(sent.map((r) => r.sentMs)),
    livePublishedUnder2s: live.filter((r) => r.sentMs >= 0 && r.sentMs < 2000)
      .length,
    recoveredPublishMs: distribution(recovered.map((r) => r.sentMs)),
    liveDisplayMs: render
      ? distribution(displayed.map((r) => r.displayMs))
      : null,
    displayedLive: render ? displayed.length : null,
    liveUnder2s: render
      ? displayed.filter((r) => r.displayMs >= 0 && r.displayMs < 2000).length
      : null,
    queueWaitMs: distribution(rows.map((r) => r.queueWaitMs)),
    recoveryMs: distribution(
      rows.filter((r) => r.state === "recovered").map((r) => r.doneMs)
    ),
  };
}
