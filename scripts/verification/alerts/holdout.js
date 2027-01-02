import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { alertPriority, personalCategory } from "@larity/contracts/alerts";
import { refusalFirstDigest, subjectDigest } from "./commercial-profile";
import {
  amountDigest,
  digest as commercialDigest,
} from "./commercial-replay.js";
import { validReasonBox } from "./display.js";
import { frozenMeetings } from "./frozen-meetings.js";
import { holdoutCoverage } from "./holdout-coverage";
import {
  freezeCorrections,
  invalidCorrections,
} from "./holdout-withdrawals.js";
import {
  issueKey,
  meetsRepresentativeTargets,
  proportion,
  requireAdjudication,
  scoreLive,
  validateExpected,
} from "./score.js";
import { fixtureDigest } from "./speech-fixture.js";

const known = [
  ...Object.values(frozenMeetings),
  {
    source: "qGFoZ8yodc4",
    digest: "8ba807a5e9428c8f755554f70f578acf499de889ad792b2f67814335c7210bbe",
  },
  {
    source: "Of39LKmX6iM",
    digest: "b610477a10b3efa6d7ce0d6041e9f8ef24c797b4a779a5ea71964f623ebf9b25",
  },
];
const digest = /^[a-f0-9]{64}$/u;
const id = /^[a-zA-Z0-9_-]+$/u;
function identifier(value) {
  assert(
    typeof value === "string" && id.test(value),
    "Use nonempty opaque identifiers"
  );
  return value;
}
function dimensions(row) {
  assert(Array.isArray(row.speakers) && row.speakers.length);
  return [
    ["organization", row.organization],
    ["scenario", row.scenario],
    ["series", row.series],
    ...row.speakers.map((v) => ["speaker", v]),
  ].map(([key, value]) => `${key}/${identifier(value)}`);
}

function checkPartitions(meetings) {
  const sources = new Set(known.map((m) => m.source));
  const hashes = new Set(known.map((m) => m.digest));
  hashes.add(commercialDigest);
  hashes.add(amountDigest);
  hashes.add(subjectDigest);
  hashes.add(refusalFirstDigest);
  hashes.add(fixtureDigest);
  const sessions = new Set();
  const groups = new Map();
  for (const row of meetings.toSorted(
    (a, b) =>
      Number(b.partition === "development") -
      Number(a.partition === "development")
  )) {
    assert(
      ["development", "representative", "challenge"].includes(row.partition),
      "Unknown partition"
    );
    identifier(row.session);
    assert(!sessions.has(row.session), "Duplicate meeting");
    sessions.add(row.session);
    for (const field of dimensions(row)) {
      const prior = groups.get(field);
      assert(!prior || prior === row.partition, "Partition overlap");
      groups.set(field, row.partition);
    }
    identifier(row.source);
    assert(typeof row.digest === "string" && digest.test(row.digest));
    if (row.partition !== "development") {
      assert(
        !(sources.has(row.source) || hashes.has(row.digest)),
        "Repeated or development recording"
      );
    }
    sources.add(row.source);
    hashes.add(row.digest);
  }
}

function label(row) {
  const { samples, ...fields } = row;
  return {
    ...fields,
    samples: samples?.map(
      ({ id, evaluations, expected, expectedWithdrawals, control }) => ({
        control,
        id,
        evaluations,
        expected,
        expectedWithdrawals,
      })
    ),
  };
}
// Store the expected hash in a trusted location before inference.
export function labelsDigest(meetings) {
  checkPartitions(meetings);
  const reviewed = meetings.filter((m) => m.partition !== "development");
  assert(reviewed.length, "Missing holdout");
  for (const room of reviewed) {
    checkLabels(room);
  }
  return createHash("sha256")
    .update(JSON.stringify(meetings.map(label)))
    .digest("hex");
}

function viewersFor(row) {
  const list = row.authorizedViewers;
  assert(
    Array.isArray(list) &&
      list.includes("speaker") &&
      new Set(list).size === list.length,
    "Invalid holdout audience"
  );
  return new Set(list.map(identifier));
}

function validateAudience(expected, viewers) {
  const groups = new Map();
  for (const risk of expected) {
    assert(viewers.has(risk.recipient), "Invalid holdout audience");
    if (personalCategory(risk.category)) {
      assert.equal(risk.recipient, "speaker", "Private holdout label");
      continue;
    }
    const key = issueKey(risk);
    const recipients = groups.get(key) ?? new Set();
    recipients.add(risk.recipient);
    groups.set(key, recipients);
  }
  for (const group of groups.values()) {
    assert.equal(group.size, viewers.size, "Incomplete holdout audience");
  }
}

function routingErrors(row, viewers) {
  let errors = 0;
  for (const sample of row.samples) {
    for (const render of sample.renders) {
      if (
        render.session !== row.session ||
        !viewers.has(render.recipient) ||
        (personalCategory(render.category) && render.recipient !== "speaker")
      ) {
        errors++;
      }
    }
    for (const removal of sample.withdrawals) {
      if (!viewers.has(removal.recipient) || removal.session !== row.session) {
        errors++;
      }
    }
  }
  return errors;
}

function checkLabels(row) {
  assert(Number.isSafeInteger(row.durationMs) && row.durationMs > 0);
  assert(
    Array.isArray(row.reviewers) &&
      new Set(row.reviewers.map(identifier)).size >= 2,
    "Independent reviewers required"
  );
  const viewers = viewersFor(row);
  assert(
    Array.isArray(row.samples) && row.samples.length,
    "Missing holdout observations"
  );
  freezeCorrections(row, viewers);
  const labels = new Set();
  const ids = new Set();
  for (const sample of row.samples) {
    identifier(sample.id);
    assert(!ids.has(sample.id), "Duplicate sample");
    ids.add(sample.id);
    assert(
      Number.isSafeInteger(sample.evaluations) && sample.evaluations > 0,
      "Missing evaluation count"
    );
    validateExpected(sample.expected);
    requireAdjudication(sample.expected);
    validateAudience(sample.expected, viewers);
    const current = new Set();
    for (const risk of sample.expected) {
      assert(
        typeof risk.category === "string" &&
          Object.hasOwn(alertPriority, risk.category)
      );
      assert(
        risk.turnId &&
          risk.claim &&
          risk.recipient &&
          risk.speechEndMs <= row.durationMs
      );
      const key = issueKey(risk);
      assert(!labels.has(key), "Repeated label across samples");
      current.add(key);
    }
    for (const key of current) {
      labels.add(key);
    }
  }
}

function checkMeeting(row) {
  const viewers = viewersFor(row);
  const deliveries = new Set();
  for (const sample of row.samples) {
    assert.equal(sample.session, row.session);
    const ids = new Set();
    for (const render of sample.renders) {
      assert(
        typeof render.category === "string" &&
          Object.hasOwn(alertPriority, render.category),
        "Unknown render category"
      );
      assert(
        validReasonBox(render.reasonBox),
        "Missing or clipped reason visibility"
      );
      assert(
        render.renderedMs <= row.durationMs,
        "Holdout display outside meeting"
      );
      assert(!deliveries.has(render.id), "Repeated delivery across samples");
      ids.add(render.id);
    }
    for (const key of ids) {
      deliveries.add(key);
    }
  }
  return {
    ...scoreLive(row.samples),
    routingErrors: routingErrors(row, viewers),
    invalidWithdrawals: invalidCorrections(row, viewers),
  };
}

function totals(rooms) {
  const sum = {
    hits: 0,
    required: 0,
    critical: 0,
    criticalHits: 0,
    rendered: 0,
    hours: 0,
  };
  for (const { score, durationMs } of rooms) {
    sum.hits += score.issues.delivered;
    sum.required += score.issues.expected;
    sum.critical += score.issueQuality.critical;
    sum.criticalHits += score.issueQuality.correctCritical;
    sum.rendered += score.issueQuality.rendered;
    sum.hours += durationMs / 3_600_000;
  }
  return sum;
}
const ratio = (a, b) => (b ? a / b : null);
function metrics(sum) {
  return {
    recall: ratio(sum.hits, sum.required),
    criticalRecall: ratio(sum.criticalHits, sum.critical),
    precision: ratio(sum.hits, sum.rendered),
    unmatchedPerHour: ratio(sum.rendered - sum.hits, sum.hours),
  };
}

// Fixed seed for repeatable meeting-level percentile intervals. Repeated
// measurements of one meeting are not additional draws.
function resample(rooms, measure) {
  let seed = 123_456_789;
  const draw = () => {
    seed = (1_664_525 * seed + 1_013_904_223) % 4_294_967_296;
    return rooms[Math.floor((seed / 4_294_967_296) * rooms.length)];
  };
  return Array.from({ length: 2000 }, () =>
    measure(Array.from({ length: rooms.length }, draw).flat())
  );
}

function uncertainty(rooms) {
  if (rooms.length < 2) {
    return null;
  }
  const runs = resample(rooms, (items) => metrics(totals(items)));
  return Object.fromEntries(
    Object.keys(runs[0]).map((key) => {
      const values = runs
        .map((r) => r[key])
        .filter((v) => v !== null)
        .sort((a, b) => a - b);
      return [
        key,
        values.length === runs.length ? [values[49], values[1949]] : null,
      ];
    })
  );
}

function indexDimensions(rooms) {
  const byDimension = new Map();
  for (const room of rooms) {
    for (const field of dimensions(room)) {
      const members = byDimension.get(field) ?? [];
      members.push(room);
      byDimension.set(field, members);
    }
  }
  return byDimension;
}

// A guest can link two otherwise disjoint series. Resample the entire
// connected component so neither side can stand in for the omitted group.
function connectedGroups(rooms) {
  const byDimension = indexDimensions(rooms);
  const unseen = new Set(rooms);
  const groups = [];
  for (const root of rooms) {
    if (!unseen.delete(root)) {
      continue;
    }
    const group = [root];
    for (const room of group) {
      for (const key of dimensions(room)) {
        for (const neighbor of byDimension.get(key) ?? []) {
          if (unseen.delete(neighbor)) {
            group.push(neighbor);
          }
        }
        byDimension.delete(key);
      }
    }
    groups.push(group);
  }
  return groups;
}

function clusterSummary(rooms, interval95) {
  const groups = connectedGroups(rooms);
  return {
    count: groups.length,
    interval95:
      groups.length === rooms.length ? interval95 : uncertainty(groups),
    leaveOneOut: groups.map((group) => ({
      excluded: group.map((room) => room.session),
      ...metrics(totals(groups.filter((g) => g !== group).flat())),
    })),
  };
}

const thresholds = { recall: 0.97, precision: 0.98, criticalRecall: 0.99 };
function minimumIfPerfect(target) {
  return Math.ceil((1.96 ** 2 * target) / (1 - target));
}

function support(counts, interval, omissions, clusters) {
  const assess = (key, hits, total) => {
    const target = thresholds[key];
    const wilson = proportion(hits, total).interval95;
    return {
      target,
      wilson95: wilson,
      minimumIfPerfect: minimumIfPerfect(target),
      sufficient: Boolean(
        wilson &&
          wilson[0] >= target &&
          interval?.[key]?.[0] >= target &&
          clusters.interval95?.[key]?.[0] >= target &&
          [...omissions, ...clusters.leaveOneOut].every(
            (m) => m[key] !== null && m[key] >= target
          )
      ),
    };
  };
  return {
    recall: assess("recall", counts.hits, counts.required),
    precision: assess("precision", counts.hits, counts.rendered),
    criticalRecall: assess(
      "criticalRecall",
      counts.criticalHits,
      counts.critical
    ),
  };
}

// Before inference, only the support ceiling is knowable. Count each
// reviewed issue once. A perfect run would display exactly that many.
function plannedSupport(rooms, keys) {
  const groups = connectedGroups(rooms);
  const counts = new Map(
    rooms.map((room) => {
      const issues = new Map(
        room.samples.flatMap((s) => s.expected.map((r) => [issueKey(r), r]))
      );
      return [
        room,
        {
          all: issues.size,
          critical: [...issues.values()].filter((r) => r.critical).length,
        },
      ];
    })
  );
  const count = (items) =>
    items.reduce(
      (sum, r) => {
        const n = counts.get(r);
        sum.all += n.all;
        sum.critical += n.critical;
        return sum;
      },
      { all: 0, critical: 0 }
    );
  const total = count(rooms);
  const draws = rooms.length > 1 ? resample(rooms, count) : [];
  if (groups.length !== rooms.length && groups.length > 1) {
    draws.push(...resample(groups, count));
  }
  const result = { groups: groups.length };
  for (const key of keys) {
    const field = key === "criticalRecall" ? "critical" : "all";
    const minimum = minimumIfPerfect(thresholds[key]);
    const issues = total[field];
    const contributingGroups = groups.filter(
      (group) => count(group)[field] > 0
    ).length;
    const emptyDraws = draws.filter((draw) => draw[field] === 0).length;
    result[key] = {
      issues,
      minimumIfPerfect: minimum,
      contributingGroups,
      emptyDraws,
      possible:
        issues >= minimum && contributingGroups >= 2 && emptyDraws === 0,
    };
  }
  return result;
}

export function holdoutPlan(meetings) {
  const labelsSha256 = labelsDigest(meetings);
  const coverage = holdoutCoverage(meetings);
  if (!meetings.some((m) => m.partition === "development")) {
    coverage.missing.push("development groups");
  }
  const supportIfPerfect = {};
  for (const partition of ["representative", "challenge"]) {
    const keys =
      partition === "representative"
        ? ["precision"]
        : ["recall", "criticalRecall"];
    const plan = plannedSupport(
      meetings.filter((m) => m.partition === partition),
      keys
    );
    supportIfPerfect[partition] = plan;
    for (const key of keys) {
      if (!plan[key].possible) {
        coverage.missing.push(`${partition}.${key}`);
      }
    }
  }
  return {
    releaseEvidence: false,
    labelsSha256,
    ...coverage,
    supportIfPerfect,
  };
}

function summarize(rooms) {
  if (!rooms.length) {
    return null;
  }
  const invalidRoutes = rooms.reduce(
    (count, r) => count + r.score.routingErrors,
    0
  );
  const invalidWithdrawals = rooms.reduce(
    (n, r) => n + r.score.invalidWithdrawals,
    0
  );
  const aggregate = scoreLive(rooms.flatMap((r) => r.samples));
  const counts = totals(rooms);
  const interval95 = uncertainty(rooms);
  const clusters = clusterSummary(rooms, interval95);
  const leaveOneOut = rooms.map((r) => ({
    excluded: r.session,
    ...metrics(totals(rooms.filter((other) => other !== r))),
  }));
  return {
    meetings: rooms.length,
    counts,
    metrics: metrics(counts),
    interval95,
    leaveOneOut,
    clusters,
    support: support(counts, interval95, leaveOneOut, clusters),
    routingErrors: invalidRoutes,
    invalidWithdrawals,
    wrongWithdrawals: aggregate.wrongWithdrawals,
    missedWithdrawals: aggregate.missedWithdrawals,
    errors: aggregate.errors,
    unaccounted: aggregate.unaccounted,
    unresolved: aggregate.unresolved,
    missingRenderTimes: aggregate.missingRenderTimes,
    issues: aggregate.issues,
    requiredLatency: aggregate.requiredLatency,
    p50: aggregate.p50,
    p95: aggregate.p95,
    categories: aggregate.categories,
    perMeeting: rooms.map(({ session, score }) => ({
      session,
      routingErrors: score.routingErrors,
      invalidWithdrawals: score.invalidWithdrawals,
      issues: score.issues,
      requiredLatency: score.requiredLatency,
      p50: score.p50,
      p95: score.p95,
      quality: score.issueQuality,
      byCategory: score.categories,
    })),
    eligibleOnPointEstimates:
      (rooms[0].partition === "representative"
        ? meetsRepresentativeTargets(aggregate)
        : aggregate.eligible) &&
      aggregate.errors === 0 &&
      invalidRoutes === 0 &&
      invalidWithdrawals === 0,
  };
}

export function evaluateHoldout(meetings, hash) {
  assert.equal(labelsDigest(meetings), hash, "Labels or partition changed");
  const rooms = meetings
    .filter((m) => m.partition !== "development")
    .map((row) => ({ ...row, score: checkMeeting(row) }));

  return {
    releaseEvidence: false,
    labelsSha256: hash,
    coverage: holdoutCoverage(meetings),
    representative: summarize(
      rooms.filter((m) => m.partition === "representative")
    ),
    challenge: summarize(rooms.filter((m) => m.partition === "challenge")),
  };
}

if (import.meta.main) {
  const [path, hash] = process.argv.slice(2);
  const rows = JSON.parse(readFileSync(path, "utf8"));
  if (hash === "--coverage") {
    console.log(JSON.stringify(holdoutPlan(rows), null, 2));
  } else {
    console.log(
      hash === "--digest"
        ? labelsDigest(rows)
        : JSON.stringify(evaluateHoldout(rows, hash), null, 2)
    );
  }
}
