import { ok } from "node:assert/strict";

function ratio(numerator, denominator) {
  return denominator ? numerator / denominator : null;
}

// Wilson interval. A perfect sample of a handful of alerts is weak evidence.
function proportion(hits, total) {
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

function measure(row, counts, delays) {
  const claimed = new Set();
  const seen = new Set();
  for (const risk of row.expected) {
    ok(
      Number.isFinite(risk.speechEndMs) && risk.speechEndMs >= 0,
      "missing speech timestamp"
    );
    ok(typeof risk.critical === "boolean", "missing criticality");
    counts.expected++;
    counts.critical += Number(risk.critical);
  }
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
    if (render.recovered) {
      counts.recovered++;
      continue;
    }
    const delay = render.renderedMs - match.speechEndMs;
    if (delay < 0) {
      counts.early++;
      continue;
    }
    counts.correct++;
    if (match.critical) {
      counts.correctCritical++;
    }
    if (delay >= 2000) {
      counts.late++;
    }
    delays.push(delay);
  }
}

function auditWithdrawals(row) {
  const pending = new Set(
    (row.expectedWithdrawals ?? []).map((w) =>
      JSON.stringify([w.id, w.recipient])
    )
  );
  let wrong = 0;
  for (const w of row.withdrawals) {
    if (!pending.delete(JSON.stringify([w.id, w.recipient]))) {
      wrong++;
    }
  }
  return { wrong, missed: pending.size };
}

function details(counts, delays) {
  const percentile = (p) => delays[Math.ceil(delays.length * p) - 1] ?? null;
  delays.sort((a, b) => a - b);
  return {
    ...counts,
    p50: percentile(0.5),
    p95: percentile(0.95),
    recall: ratio(counts.correct, counts.expected),
    precision: ratio(counts.correct, counts.rendered),
    criticalRecall: ratio(counts.correctCritical, counts.critical),
    underTwoSeconds: ratio(counts.correct - counts.late, counts.expected),
    recallStats: proportion(counts.correct, counts.expected),
    precisionStats: proportion(counts.correct, counts.rendered),
    criticalStats: proportion(counts.correctCritical, counts.critical),
  };
}

function meetsTargets(result) {
  return (
    result.p50 !== null &&
    result.p50 <= 1500 &&
    result.p95 < 2000 &&
    result.recall >= 0.97 &&
    result.criticalRecall >= 0.99 &&
    result.precision >= 0.98 &&
    !result.duplicates &&
    !result.wrongWithdrawals &&
    !result.missedWithdrawals &&
    !result.leaks &&
    !result.wrongRecipient &&
    !result.unaccounted &&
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

export function scoreLive(rows) {
  ok(rows.length, "empty replay");
  const seen = new Set();
  const counts = tally();
  const delays = [];
  let wrongWithdrawals = 0,
    missedWithdrawals = 0,
    unaccounted = 0,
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
    errors += row.errors.length;
    const missing = row.missingRenderTimes ?? 0;
    ok(
      Number.isSafeInteger(missing) && missing >= 0,
      "invalid missing render count"
    );
    missingRenderTimes += missing;
    for (const amount of row.charges) {
      if (amount === null) {
        unknownCharges++;
      } else {
        ok(Number.isFinite(amount) && amount >= 0, "invalid charge");
        chargeUsd += amount;
      }
    }
    measure(row, counts, delays);
    const audit = auditWithdrawals(row);
    wrongWithdrawals += audit.wrong;
    missedWithdrawals += audit.missed;
  }
  const result = {
    ...details(counts, delays),
    wrongWithdrawals,
    missedWithdrawals,
    unaccounted,
    missingRenderTimes,
    errors,
    chargeUsd,
    unknownCharges,
  };
  return {
    ...result,
    eligible: meetsTargets(result),
    categories: byCategory(rows),
  };
}
