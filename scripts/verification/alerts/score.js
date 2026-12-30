import { ok } from "node:assert/strict";

function ratio(numerator, denominator) {
  return denominator ? numerator / denominator : null;
}

// Wilson interval. A perfect sample of a handful of alerts is weak evidence.
export function proportion(hits, total) {
  if (!total) {
    return { hits, total, rate: null, interval95: null };
  }
  const rate = hits / total;
  const z = 1.96;
  const center = rate + (z * z) / (2 * total);
  const width =
    z * Math.sqrt((rate * (1 - rate) + (z * z) / (4 * total)) / total);
  const scale = 1 + (z * z) / total;
  return {
    hits,
    total,
    rate,
    interval95: [
      Math.max(0, (center - width) / scale),
      Math.min(1, (center + width) / scale),
    ],
  };
}

function tally() {
  return {
    expected: 0,
    critical: 0,
    incorrectEvidence: 0,
    incorrectSeverity: 0,
    expired: 0,
    correct: 0,
    correctCritical: 0,
    rendered: 0,
    late: 0,
    early: 0,
    recovered: 0,
    wrongRecipient: 0,
    duplicates: 0,
    leaks: 0,
  };
}
function findMatch(row, render, counts) {
  const matching = row.expected.filter(
    (r) =>
      r.turnId === render.turnId &&
      r.replacesId === render.replacesId &&
      r.claim === render.claim &&
      r.category === render.category &&
      r.ruleId === render.ruleId
  );
  const match = matching.find((r) => r.recipient === render.recipient);
  if (!match && matching.length) {
    counts.wrongRecipient++;
  }
  return match;
}

export function issueKey(risk) {
  return JSON.stringify([
    risk.turnId,
    risk.category,
    risk.claim,
    risk.ruleId,
    risk.replacesId,
  ]);
}

// Older replay rows may omit fields. Holdouts and grouped releases cannot.
export function requireAdjudication(expected) {
  const seen = new Map();
  for (const risk of expected) {
    ok(
      typeof risk.evidenceId === "string" &&
        risk.evidenceId.trim().length &&
        typeof risk.severity === "string" &&
        risk.severity.length &&
        Number.isFinite(risk.usefulUntilMs),
      "Incomplete adjudication"
    );
    const key = issueKey(risk);
    const value = JSON.stringify([
      risk.evidenceId,
      risk.severity,
      risk.usefulUntilMs,
      risk.speechEndMs,
    ]);
    ok(!seen.has(key) || seen.get(key) === value, "Inconsistent adjudication");
    seen.set(key, value);
  }
}

export function validateExpected(expected, counts = tally()) {
  const seen = new Set();
  for (const risk of expected) {
    ok(
      Number.isFinite(risk.speechEndMs) && risk.speechEndMs >= 0,
      "missing speech timestamp"
    );
    ok(typeof risk.critical === "boolean", "missing criticality");
    const address = JSON.stringify([issueKey(risk), risk.recipient]);
    ok(!seen.has(address), "duplicate risk label for recipient");
    seen.add(address);
    if (risk.usefulUntilMs !== undefined) {
      ok(
        Number.isFinite(risk.usefulUntilMs) &&
          risk.usefulUntilMs >= risk.speechEndMs,
        "invalid useful deadline"
      );
    }
    if (risk.severity !== undefined) {
      ok(
        ["low", "medium", "high", "critical"].includes(risk.severity) &&
          (risk.severity === "critical") === risk.critical,
        "inconsistent severity label"
      );
    }
    if (risk.evidenceId !== undefined) {
      ok(
        typeof risk.evidenceId === "string" && risk.evidenceId.length > 0,
        "invalid evidence label"
      );
    }
    counts.expected++;
    counts.critical += Number(risk.critical);
  }
}

function supportedDisplay(match, render, counts) {
  if (match.severity !== undefined && render.severity !== match.severity) {
    counts.incorrectSeverity++;
    return false;
  }
  if (
    match.evidenceId !== undefined &&
    render.evidenceId !== match.evidenceId
  ) {
    counts.incorrectEvidence++;
    return false;
  }
  if (
    match.usefulUntilMs !== undefined &&
    render.renderedMs > match.usefulUntilMs
  ) {
    counts.expired++;
    return false;
  }
  return true;
}

function measure(row, counts, delays, issues) {
  const claimed = new Set();
  const seen = new Set();
  const displayed = new Map();
  validateExpected(row.expected, counts);
  for (const render of row.renders.toSorted(
    (a, b) => a.renderedMs - b.renderedMs
  )) {
    ok(
      render.id &&
        render.recipient &&
        Number.isFinite(render.renderedMs) &&
        render.renderedMs >= 0,
      "invalid render"
    );
    counts.rendered++;
    if (render.session !== row.session) {
      counts.leaks++;
      continue;
    }
    const key = JSON.stringify([render.recipient, render.id]);
    const match = findMatch(row, render, counts);
    if (seen.has(key) || (match && claimed.has(match))) {
      counts.duplicates++;
      continue;
    }
    seen.add(key);
    if (!match) {
      continue;
    }
    claimed.add(match);
    issues?.recipients?.set(match, { render, credited: false });
    if (render.recovered) {
      counts.recovered++;
      continue;
    }
    const delay = render.renderedMs - match.speechEndMs;
    if (delay < 0) {
      counts.early++;
      continue;
    }
    if (!supportedDisplay(match, render, counts)) {
      continue;
    }
    counts.correct++;
    counts.correctCritical += Number(match.critical);
    if (delay >= 2000) {
      counts.late++;
    }
    delays.push(delay);
    displayed.set(match, { delay, render });
    issues?.recipients?.set(match, { render, credited: true });
  }
  if (issues) {
    collectIssues(row, displayed, issues);
  }
}

// Count one risk at the last required viewer's first valid display. Evidence
// from different alert IDs cannot complete a single shared notification.
function collectIssues({ expected, renders }, displayed, issues) {
  const groups = new Map();
  for (const risk of expected) {
    const key = issueKey(risk);
    const group = groups.get(key) ?? { critical: risk.critical, views: [] };
    ok(group.critical === risk.critical, "inconsistent criticality");
    group.views.push(displayed.get(risk));
    groups.set(key, group);
  }
  issues.expected += groups.size;
  const byId = new Map();
  const conflicts = new Set();
  for (const render of renders) {
    const key = issueKey(render);
    if (byId.has(render.id) && byId.get(render.id) !== key) {
      conflicts.add(render.id);
    }
    byId.set(render.id, key);
  }
  issues.inconsistentIds += conflicts.size;
  issues.rendered += byId.size;
  for (const { critical, views } of groups.values()) {
    issues.critical += Number(critical);
    if (views.some((view) => view && conflicts.has(view.render.id))) {
      continue;
    }
    if (new Set(views.filter(Boolean).map((r) => r.render.id)).size > 1) {
      issues.inconsistentIds++;
    } else if (views.every(Boolean)) {
      issues.correctCritical += Number(critical);
      const last = views.reduce((a, b) => (a.delay >= b.delay ? a : b));
      issues.delays.push(last.delay);
      issues.onIssue?.(last.render, last.delay);
    }
  }
}

// A missing or uncredited display ranks after all successful displays.
// Preserve the historical percentiles for the delivered subset alongside it.
function latency(delays, expected) {
  delays.sort((a, b) => a - b);
  const ranks = (size) => ({
    p50: delays[Math.ceil(size * 0.5) - 1] ?? null,
    p95: delays[Math.ceil(size * 0.95) - 1] ?? null,
  });
  return { ...ranks(delays.length), requiredLatency: ranks(expected) };
}

function issueStats({ expected, delays }) {
  return {
    expected,
    delivered: delays.length,
    underTwoSeconds: delays.filter((n) => n < 2000).length,
    ...latency(delays, expected),
  };
}

function auditWithdrawals(row) {
  const pending = new Set(
    (row.expectedWithdrawals ?? []).map((w) =>
      JSON.stringify([w.turnId, w.id, w.recipient])
    )
  );
  ok(
    pending.size === (row.expectedWithdrawals?.length ?? 0),
    "duplicate withdrawal label"
  );
  let wrong = 0;
  for (const w of row.withdrawals) {
    if (
      w.session !== row.session ||
      !pending.delete(JSON.stringify([w.turnId, w.id, w.recipient]))
    ) {
      wrong++;
    }
  }
  return { wrong, missed: pending.size };
}

function details(counts, delays) {
  return {
    ...counts,
    ...latency(delays, counts.expected),
    recall: ratio(counts.correct, counts.expected),
    precision: ratio(counts.correct, counts.rendered),
    criticalRecall: ratio(counts.correctCritical, counts.critical),
    underTwoSeconds: ratio(counts.correct - counts.late, counts.expected),
    recallStats: proportion(counts.correct, counts.expected),
    precisionStats: proportion(counts.correct, counts.rendered),
    criticalStats: proportion(counts.correctCritical, counts.critical),
  };
}

function meetsQuality(result, representative = false) {
  return (
    result.requiredLatency.p50 !== null &&
    result.requiredLatency.p50 <= 1500 &&
    result.requiredLatency.p95 !== null &&
    result.requiredLatency.p95 < 2000 &&
    result.recall >= 0.97 &&
    (result.criticalRecall >= 0.99 ||
      (representative && result.critical === 0)) &&
    result.precision >= 0.98
  );
}

function meetsTargets(result, representative = false) {
  return (
    meetsQuality(result, representative) &&
    !result.duplicates &&
    !result.inconsistentIds &&
    !result.wrongWithdrawals &&
    !result.missedWithdrawals &&
    !result.leaks &&
    !result.wrongRecipient &&
    !result.unaccounted &&
    !result.unresolved &&
    !result.missingRenderTimes
  );
}

function byCategory(rows) {
  const groups = new Map();
  for (const row of rows) {
    const categories = new Set(
      [...row.expected, ...row.renders].map((r) => r.category)
    );
    for (const category of categories) {
      if (!groups.has(category)) {
        groups.set(category, { counts: tally(), delays: [] });
      }
      const group = groups.get(category);
      measure(
        {
          ...row,
          expected: row.expected.filter((r) => r.category === category),
          renders: row.renders.filter((r) => r.category === category),
        },
        group.counts,
        group.delays
      );
    }
  }
  return Object.fromEntries(
    Array.from(groups, ([key, g]) => [key, details(g.counts, g.delays)])
  );
}

export function scoreLive(rows, onIssue, recipients) {
  ok(rows.length, "empty replay");
  const seen = new Set();
  const counts = tally();
  const delays = [];
  const issues = {
    expected: 0,
    rendered: 0,
    critical: 0,
    correctCritical: 0,
    delays: [],
    inconsistentIds: 0,
    onIssue,
    recipients,
  };
  let wrongWithdrawals = 0,
    missedWithdrawals = 0,
    unaccounted = 0,
    unresolved = 0,
    errors = 0,
    chargeUsd = 0,
    unknownCharges = 0,
    missingRenderTimes = 0;
  for (const row of rows) {
    const key = JSON.stringify([row.session, row.id]);
    ok(row.session && row.id && !seen.has(key), "missing or duplicate sample");
    seen.add(key);
    ok(
      Number.isSafeInteger(row.evaluations) &&
        Number.isSafeInteger(row.accounted) &&
        row.evaluations > 0 &&
        row.accounted >= 0 &&
        row.accounted <= row.evaluations,
      "invalid accounting"
    );
    unaccounted += row.evaluations - row.accounted;
    const failed = row.unresolved ?? 0;
    ok(
      Number.isSafeInteger(failed) && failed >= 0 && failed <= row.accounted,
      "invalid unresolved count"
    );
    unresolved += failed;
    errors += row.errors.length;
    const missing = row.missingRenderTimes ?? 0;
    ok(
      Number.isSafeInteger(missing) && missing >= 0,
      "invalid missing render count"
    );
    missingRenderTimes += missing;
    for (const charge of row.charges) {
      const amount = charge?.usd ?? charge;
      if (amount === null) {
        unknownCharges++;
      } else {
        ok(Number.isFinite(amount) && amount >= 0, "invalid charge");
        chargeUsd += amount;
      }
    }
    measure(row, counts, delays, issues);
    const audit = auditWithdrawals(row);
    wrongWithdrawals += audit.wrong;
    missedWithdrawals += audit.missed;
  }
  const result = {
    ...details(counts, delays),
    inconsistentIds: issues.inconsistentIds,
    wrongWithdrawals,
    missedWithdrawals,
    unaccounted,
    unresolved,
    missingRenderTimes,
    errors,
    chargeUsd,
    unknownCharges,
  };
  const complete = issueStats(issues);
  const issueQuality = {
    rendered: issues.rendered,
    critical: issues.critical,
    correctCritical: issues.correctCritical,
    precision: ratio(complete.delivered, issues.rendered),
    recall: ratio(complete.delivered, complete.expected),
    criticalRecall: ratio(issues.correctCritical, issues.critical),
  };
  return {
    ...result,
    issues: complete,
    issueQuality,
    eligible:
      meetsTargets(result) && meetsQuality({ ...complete, ...issueQuality }),
    categories: byCategory(rows),
  };
}

// A representative mix may contain no critical positives. The independent
// challenge partition must still establish critical recall with support.
export function meetsRepresentativeTargets(score) {
  return (
    meetsTargets(score, true) &&
    meetsQuality({ ...score.issues, ...score.issueQuality }, true)
  );
}
