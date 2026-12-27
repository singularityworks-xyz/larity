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

// Only request the full JSC heap walk outside the timed workload. Process
// counters are a separate series and do not measure the same heap quantity.
export function sampleMemory(boundaryHeap) {
  const { rss, heapUsed, heapTotal, external, arrayBuffers } =
    process.memoryUsage();
  return {
    rss,
    heapUsedBytes: heapUsed,
    heapTotalBytes: heapTotal,
    externalBytes: external,
    arrayBufferBytes: arrayBuffers,
    ...(boundaryHeap ? { jsBytes: boundaryHeap() } : {}),
  };
}

export function recordInvocation(row, invokedAt, decodedAt) {
  row.attempts++;
  row.firstModelInvokeMs ??= invokedAt - row.at;
  // Preserve the archived metric, including prompt decoding and deferred work.
  row.queueWaitMs ??= decodedAt - row.at;
}

function isRecovered(row) {
  return row.recovered || row.state === "recovered";
}

export function summarize(rows, render = false) {
  const scheduler = rows.map((r) => r.schedulerWaitMs).filter(Number.isFinite);
  const model = rows.map((r) => r.firstModelInvokeMs).filter(Number.isFinite);
  const risks = rows.filter((r) => r.expected);
  const sent = risks.filter(
    (r) =>
      (r.state === "complete" || r.state === "recovered") &&
      Number.isFinite(r.sentMs) &&
      r.sentMs >= 0
  );
  const live = sent.filter((r) => !isRecovered(r));
  const recovered = sent.filter(isRecovered);
  // The browser's wall-clock origin and the server timer round independently.
  const displayed = live.filter(
    (r) =>
      Number.isFinite(r.displayMs) &&
      r.displayMs >= 0 &&
      r.displayMs + 1 >= r.sentMs
  );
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
    livePublishedUnder2s: live.filter((r) => r.sentMs < 2000).length,
    recoveredPublishMs: distribution(recovered.map((r) => r.sentMs)),
    liveDisplayMs: render
      ? distribution(displayed.map((r) => r.displayMs))
      : null,
    displayedLive: render ? displayed.length : null,
    liveUnder2s: render
      ? displayed.filter((r) => r.displayMs < 2000).length
      : null,
    schedulerSamples: scheduler.length,
    schedulerWaitMs: distribution(scheduler),
    firstModelSamples: model.length,
    firstModelInvokeMs: distribution(model),
    queueWaitMs: distribution(rows.map((r) => r.queueWaitMs)),
    recoveryMs: distribution(
      rows.filter((r) => r.state === "recovered").map((r) => r.doneMs)
    ),
  };
}
