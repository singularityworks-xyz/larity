// A wall-clock test of the actual final-turn engine with deterministic model,
// storage and transport adapters. It never calls a paid provider.
import { heapStats } from "bun:jsc";
import assert from "node:assert/strict";
import { gc, sleep } from "bun";
import { MeetingPipelineEngine } from "../../../packages/meeting-mode/src/analysis/engine";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import {
  getMetricsSnapshot,
  resetMetrics,
} from "../../../packages/meeting-mode/src/analysis/metrics";
import { openRenderer } from "./browser";
import {
  distribution,
  recordInvocation,
  sampleMemory,
  summarize,
  turnsAt,
} from "./soak-metrics";
import { emberUsd } from "./usage";

const seconds = Number(process.env.SOAK_SECONDS ?? 3600);
const speed = Number(process.env.SOAK_SPEED ?? 1);
const target = Number(process.env.SOAK_COUNT ?? 100);
const render = process.argv.includes("--render");
const cooldown = process.argv.includes("--cooldown");
assert(!cooldown || (speed === 1 && !process.argv.includes("--healthy")));
const immediateDeferral = process.argv.includes("--immediate-deferral");
const retryAfterMs = Number(process.env.SOAK_RETRY_AFTER_MS ?? 3000);
assert(cooldown || !(immediateDeferral || process.env.SOAK_RETRY_AFTER_MS));
assert(
  Number.isSafeInteger(retryAfterMs) &&
    retryAfterMs > 0 &&
    retryAfterMs <= 60_000
);
const faultInjection = !(cooldown || process.argv.includes("--healthy"));
const ramp = !process.argv.includes("--single");
assert(Number.isInteger(seconds) && seconds >= 12 && seconds <= 7200);
assert(Number.isInteger(speed) && speed >= 1 && speed <= 100);
assert(Number.isInteger(target) && target >= 2 && target <= 100);
assert(!render || speed === 1);
const emit = (report) => console.log(JSON.stringify(report));
const now = () => performance.now();
const boundaryMemory = () => sampleMemory(() => heapStats().heapSize);
const wait = (ms) => sleep(Math.max(1, Math.round(ms / speed)));
const pattern = /\bS(\d+)T(\d+)\b/u;
const riskRate = 40;
const expected = (seq) => seq % riskRate === 2;
const personal = (seq) => seq % (2 * riskRate) === 2;
const neutral = {
  intent: "general",
  commitmentType: null,
  tone: "neutral",
  confidence: 1,
  riskSignals: [],
  extractedData: {},
};
const clean = {
  forceTier4: true,
  noveltyScore: 0,
  ledgerMatches: [],
  memoryMatches: [],
};
// Match the current owner's durable CAS rule in saveTurnAnalysis. A reserved
// attempt can be settled exactly once without incrementing the attempt again.
function writable(previous, next) {
  if (!(previous && ["pending", "deferred"].includes(previous.state))) {
    return false;
  }
  if (previous.attempt !== next.attempt) {
    return previous.attempt < next.attempt;
  }
  return (
    previous.state === "deferred" &&
    previous.reason === "recovering" &&
    (["recovered", "unresolved"].includes(next.state) ||
      (next.state === "deferred" &&
        ["delivery", "withdrawal"].includes(next.reason)))
  );
}
function room(index) {
  const id = `room-${index}`;
  const owner = `speaker-${index}`;
  const archive = new Map();
  const rows = [];
  const plans = new Map();
  const store = {
    load: (onlyPending) =>
      Promise.resolve(
        [...archive.values()].filter(
          (x) =>
            !onlyPending || ["pending", "deferred"].includes(x.checkpoint.state)
        )
      ),
    save: (turn, checkpoint) => {
      const entry = archive.get(turn.utteranceId);
      if (!writable(entry?.checkpoint, checkpoint)) {
        return Promise.resolve(false);
      }
      if (checkpoint.state !== "deferred") {
        r.outstanding--;
      }
      entry.checkpoint = checkpoint;
      const row = plans.get(turn.utteranceId);
      row.state = checkpoint.state;
      row.doneMs = now() - row.at;
      if (checkpoint.state === "deferred") {
        row.deferred = checkpoint.reason;
      }
      if (index !== 2 && checkpoint.state !== "deferred") {
        archive.delete(turn.utteranceId);
      }
      return Promise.resolve(true);
    },
  };
  const r = {
    index,
    id,
    owner,
    archive,
    plans,
    store,
    rows,
    history: [],
    starts: 0,
    errors: 0,
    rateLimits: 0,
    input: 0,
    output: 0,
    classifiers: 0,
    classifierFailures: 0,
    peakPending: 0,
    outstanding: 0,
    violations: 0,
    duplicates: 0,
  };
  return r;
}
function admit(engine, r, second) {
  const seq = r.rows.length;
  const token = `S${r.index}T${seq}`;
  let text = `We discussed the scheduled delivery of order ${token}.`;
  if (expected(seq)) {
    text = personal(seq)
      ? `I guarantee free support for order ${token}.`
      : `I disclosed restricted data for order ${token}.`;
  }
  const row = {
    second,
    at: now(),
    epoch: Date.now(),
    expected: expected(seq),
    state: "pending",
    attempts: 0,
  };
  const turn = {
    utteranceId: token,
    revision: 1,
    sessionId: r.id,
    channel: 0,
    startOffset: second,
    duration: 1,
    timestamp: row.epoch,
    wordCount: 8,
    confidenceScore: 1,
    mergedCount: 1,
    embedding: [1, 0],
    text,
    speaker: {
      name: "Fixture",
      type: "TEAM",
      confidence: 1,
      speakerId: r.owner,
      userId: r.owner,
      isCurrentUser: true,
      diarizationIndices: [0],
    },
  };
  r.plans.set(token, row);
  r.archive.set(token, {
    utterance: turn,
    checkpoint: { version: 1, state: "pending", attempt: 0 },
  });
  r.outstanding++;
  r.rows.push(row);
  r.history.push(turn);
  if (r.history.length > 48) {
    r.history.shift();
  }
  engine.evaluateUtteranceQueued(turn, (_turn, result) => {
    // The engine timestamps live jobs as they start. Deferred-only turns
    // can reach the model without ever occupying a live scheduler slot.
    row.schedulerWaitMs = result.latencies.queueMs;
    return Promise.resolve();
  });
}
function decodeRequest(rooms, prompt) {
  const invokedAt = now();
  const { CURRENT, history } = JSON.parse(prompt);
  const risks = [];
  let request, seq, attempt;
  for (const clause of CURRENT.clauses) {
    const [token, roomIndex, ordinal] = clause.text.match(pattern) ?? [];
    const r = rooms[Number(roomIndex)];
    const entry = r.plans.get(token);
    if (
      CURRENT.speaker !== "TEAM1" ||
      (request && request !== r) ||
      history.some(
        (e) =>
          e.speaker !== CURRENT.speaker ||
          !r.plans.has(pattern.exec(e.text)?.[0])
      )
    ) {
      r.violations++;
    }
    recordInvocation(entry, invokedAt, now());
    request = r;
    seq ??= Number(ordinal);
    attempt ??= entry.attempts;
    if (expected(Number(ordinal))) {
      risks.push({
        kind: personal(Number(ordinal))
          ? "risky_commitment"
          : "information_risk",
        severity: "critical",
        confidence: 0.98,
        claim: clause.index,
        ref: 0,
      });
    }
  }
  return { request, seq, attempt, risks };
}
function conditions(request, seq, attempt) {
  const pause = cooldown && request.index === 0 && seq === 0 && attempt === 1;
  const injected =
    faultInjection && attempt === 1 && (seq + request.index) % 53 === 2;
  const throttle =
    faultInjection && attempt === 1 && (seq * 3 + request.index) % 137 === 10;
  const slow =
    faultInjection &&
    (request.index === 3 || (seq + 17 * request.index) % 30 === 8);
  const duration = slow ? 2750 : 780 + ((seq * 79 + request.index * 151) % 700);
  return { pause, injected, throttle: throttle || pause, duration };
}
function simulatedDecision(rooms) {
  let resumeAt = 0;
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    provider: "meta",
    timeoutMs: Math.max(250, Math.ceil(3500 / speed)),
    invoke: async (prompt) => {
      const { request, seq, attempt, risks } = decodeRequest(rooms, prompt);
      request.starts++;
      if (now() < resumeAt) {
        request.violations++;
      }
      const { pause, injected, throttle, duration } = conditions(
        request,
        seq,
        attempt
      );
      await wait(throttle ? 120 : duration);
      if (pause) {
        resumeAt = now() + retryAfterMs;
      }
      if (injected || throttle) {
        request.errors++;
        if (throttle) {
          request.rateLimits++;
        }
        throw Object.assign(new Error("Injected provider refusal"), {
          status: throttle ? 429 : 503,
          headers: pause
            ? new Headers({ "retry-after-ms": String(retryAfterMs) })
            : undefined,
        });
      }
      const text = JSON.stringify({ risks });
      const usage = {
        promptTokens: Math.ceil(prompt.length / 4) + 320,
        completionTokens: Math.ceil(text.length / 4),
      };
      request.input += usage.promptTokens;
      request.output += usage.completionTokens;
      return { text, ...usage };
    },
  });
  return {
    grouped: true,
    requiresClassification: true,
    cooldownMs: () => analyzer.cooldownMs(),
    analyze(context, input, signal, options) {
      const r = rooms[Number(pattern.exec(context.utterance)?.[1])];
      if (
        r.id !== context.sessionId ||
        r.owner !== context.speaker.userId ||
        r.owner !== input.speaker.userId
      ) {
        r.violations++;
      }
      return analyzer.analyze(
        context,
        input,
        signal,
        immediateDeferral && options ? { urgent: options.urgent } : options
      );
    },
  };
}

function engineFor(rooms, renderer, displays) {
  const byId = new Map(rooms.map((r) => [r.id, r]));
  return new MeetingPipelineEngine({
    liveAnalyzer: simulatedDecision(rooms),
    liveCostPolicy: "meter",
    liveConcurrency: 2,
    recoveryDelayMs: Math.ceil(200 / speed),
    analysisStore: (id) => byId.get(id).store,
    liveTier2Enricher: {
      enrich: async (input) => {
        const [, index, ordinal] = input.utterance.match(pattern);
        const r = rooms[Number(index)];
        const seq = Number(ordinal);
        r.classifiers++;
        await wait(
          faultInjection && seq % 17 === 1 ? 2900 : 940 + ((seq * 31) % 600)
        );
        if (faultInjection && seq % 31 === 9) {
          r.classifierFailures++;
          return { classification: null, usage: [] };
        }
        r.input += 850;
        r.output += 120;
        return { classification: neutral, usage: [] };
      },
    },
    getContextPayload: () => Promise.resolve(null),
    finalizer: {
      getRecentUtterancesChronological: (id) => byId.get(id).history,
      getRecentEmbeddings: () => [],
      getRecentSameSpeakerText: () => [],
      applyTier2TopicDelta: () => Promise.resolve(),
    },
    tier3: { evaluate: () => Promise.resolve(clean) },
    constraintManager: {
      ensureHydrated: () => Promise.resolve(),
      getAll: () => [],
      processUtterance: () => Promise.resolve(),
    },
    commitmentManager: {
      hydrateSession: () => Promise.resolve(),
      getAll: () => [],
      search: () => [],
      addCommitment: () => Promise.resolve(),
    },
    tier4Alerts: {
      publish: (id, a) => {
        const r = byId.get(id);
        const row = r.plans.get(a.triggerUtteranceId);
        const seq = Number(pattern.exec(a.triggerUtteranceId)?.[2]);
        if (
          !row?.expected ||
          a.speaker.userId !== r.owner ||
          (personal(seq)
            ? a.targetUserId !== r.owner || a.routing !== "personal"
            : a.targetUserId || a.routing !== "shared")
        ) {
          r.violations++;
          return Promise.resolve();
        }
        if (row.sentMs !== undefined) {
          r.duplicates++;
        }
        row.sentMs = now() - row.at;
        row.recovered = !!a.recovered;
        if (renderer && r.index < 2) {
          displays.set(a.id, { row, viewer: r.owner });
          renderer.event(r.owner, {
            ...a,
            sessionId: id,
            type: "alert",
            grouped: true,
          });
        }
        return Promise.resolve();
      },
      retract: () => Promise.reject(new Error("Unexpected withdrawal")),
    },
  });
}

function stats(r, rows, renderer) {
  const {
    id,
    starts,
    errors,
    rateLimits,
    input,
    output,
    classifiers,
    classifierFailures,
    peakPending,
    violations,
    duplicates,
  } = r;
  return {
    id,
    ...summarize(rows, !!renderer && r.index < 2),
    starts,
    errors,
    rateLimits,
    input,
    output,
    classifiers,
    classifierFailures,
    peakPending,
    violations,
    duplicates,
    modeledUsd: emberUsd(input, output),
  };
}
function aggregate(rooms, renderer) {
  const all = rooms.flatMap((r) => r.rows);
  const sum = (k) => rooms.reduce((n, r) => n + r[k], 0);
  const input = sum("input"),
    output = sum("output");
  const estimatedUsd = emberUsd(input, output);
  return {
    ...summarize(all),
    starts: sum("starts"),
    providerErrors: sum("errors"),
    rateLimits: sum("rateLimits"),
    classifierFailures: sum("classifierFailures"),
    violations: sum("violations"),
    duplicates: sum("duplicates"),
    peakBacklog: Math.max(...rooms.map((r) => r.peakPending)),
    estimatedUsd,
    estimatedTokens: { input, output },
    displaySample: renderer
      ? summarize(
          rooms.slice(0, 2).flatMap((r) => r.rows),
          true
        )
      : null,
  };
}
function capture(views, displays) {
  for (const event of views?.events ?? []) {
    const { row, viewer } = displays.get(event.id);
    assert.equal(event.viewer, viewer);
    row.displayMs = event.at - row.epoch;
  }
}

function windowSummary(rooms, from, to) {
  const rows = rooms.flatMap((r) =>
    r.rows.filter((row) => row.second >= from && row.second < to)
  );
  return summarize(rows);
}
async function stage(n, length, phase) {
  resetMetrics();
  gc(true);
  const rooms = Array.from({ length: n }, (_, i) => room(i));
  const views =
    render && phase === "target"
      ? await openRenderer(
          rooms.slice(0, 2).map((r) => ({
            userId: r.owner,
            sessionId: r.id,
            disableExpiry: false,
          }))
        )
      : null;
  const displays = new Map();
  const engine = engineFor(rooms, views, displays);
  const begin = boundaryMemory();
  const memoryProbeUs = [];
  const start = now();
  let peak = begin.rss;
  let maxDrift = 0;
  const progress = [];
  let restart;
  try {
    for (let second = 0; second < length; second++) {
      const due = start + (second * 1000) / speed;
      if (now() < due) {
        await sleep(Math.ceil(due - now()));
      }
      maxDrift = Math.max(maxDrift, now() - due);
      if (faultInjection && second === Math.floor(length / 2) && n > 2) {
        restart = rooms[2].id;
        engine.closeSession(restart);
        await engine.resumeAnalysis(restart);
      }
      for (const r of rooms) {
        for (let i = 0; i < turnsAt(r.index, second); i++) {
          admit(engine, r, second);
        }
        r.peakPending = Math.max(r.peakPending, r.outstanding);
      }
      const probeStart = now();
      const snapshot = sampleMemory();
      memoryProbeUs.push((now() - probeStart) * 1000);
      peak = Math.max(peak, snapshot.rss);
      if (second % 300 === 0) {
        const row = {
          phase,
          n,
          second,
          ...snapshot,
          waiting: rooms.reduce((k, r) => k + r.outstanding, 0),
        };
        progress.push(row);
        emit({ event: "progress", ...row });
      }
      assert(
        snapshot.rss < 3500 * 1024 * 1024,
        "Stopping before the memory safety limit"
      );
    }
    const remaining = start + (length * 1000) / speed - now();
    if (remaining > 0) {
      await sleep(Math.ceil(remaining));
    }
    const heldMs = Math.round(now() - start);
    const drainStart = now();
    await Promise.all(rooms.map((r) => engine.waitForIdle(r.id)));
    const drainedMs = Math.round(now() - drainStart);
    if (views) {
      await views.snapshot();
      capture(views, displays);
    }
    const totals = aggregate(rooms, views);
    const window = Math.min(600, Math.floor(length / 2));
    const first = windowSummary(rooms, 0, window);
    const last = windowSummary(rooms, length - window, length);
    const meetings = rooms.map((r) => stats(r, r.rows, views));
    const counters = getMetricsSnapshot().counters;
    const beforeClose = boundaryMemory();
    for (const r of rooms) {
      engine.closeSession(r.id);
    }
    rooms.length = 0;
    displays.clear();
    gc(true);
    const result = {
      event: "stage",
      profile: "simulated-providers",
      faultInjection,
      cooldown,
      immediateDeferral,
      retryAfterMs: cooldown ? retryAfterMs : undefined,
      phase,
      n,
      speed,
      length,
      heldMs,
      drainedMs,
      restart,
      maxDriftMs: Math.ceil(maxDrift),
      begin,
      peakRss: peak,
      beforeClose,
      afterClose: boundaryMemory(),
      memorySources: {
        jsBytes: "bun:jsc heapStats.heapSize at boundaries only",
        rss: "process.memoryUsage.rss",
        heapUsedBytes: "process.memoryUsage.heapUsed",
        heapTotalBytes: "process.memoryUsage.heapTotal",
        externalBytes: "process.memoryUsage.external",
        arrayBufferBytes: "process.memoryUsage.arrayBuffers",
      },
      timingSources: {
        schedulerWaitMs:
          "engine enqueue to live scheduler start for measured live jobs",
        firstModelInvokeMs:
          "turn submission to first simulated model invocation, including recovery",
        queueWaitMs:
          "turn submission to first decoded simulated model request, including recovery",
        memoryProbeUs: "synchronous process memory sample in microseconds",
      },
      memoryProbeUs: {
        samples: memoryProbeUs.length,
        all: distribution(memoryProbeUs),
        first: distribution(memoryProbeUs.slice(0, window)),
        last: distribution(memoryProbeUs.slice(-window)),
      },
      totals,
      window,
      first,
      last,
      progress,
      meetings,
      counters,
      perRoomP95: distribution(meetings.map((m) => m.livePublishMs?.p95)),
    };
    emit(result);
    return totals;
  } finally {
    engine.closeAll();
    await views?.close();
  }
}

const reports = [];
if (ramp) {
  for (const n of [1, 10, 25, 50].filter((v) => v < target)) {
    reports.push(await stage(n, 12, "ramp"));
  }
}
reports.push(await stage(target, seconds, "target"));
if (ramp) {
  reports.push(
    await stage(
      target + Math.max(1, Math.floor(target / 10)),
      Math.min(seconds, 60),
      "overload"
    )
  );
}
for (const totals of reports) {
  for (const key of [
    "violations",
    "duplicates",
    "unaccounted",
    "missing",
    "unresolved",
  ]) {
    assert.equal(totals[key], 0, key);
  }
  if (cooldown) {
    assert.equal(totals.rateLimits, 1);
    assert.equal(
      totals.firstModelSamples,
      totals.turns,
      "Unexamined turns after provider pause"
    );
  }
  if (!faultInjection) {
    assert.equal(totals.providerErrors, cooldown ? 1 : 0);
    assert.equal(totals.classifierFailures, 0);
  }
  if (totals.displaySample) {
    assert.equal(totals.displaySample.displayedLive, totals.displaySample.live);
  }
}
emit({ event: "finished", stages: reports.length });
