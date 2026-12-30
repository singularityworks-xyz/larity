import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  commercialOrder,
  commercialProfile,
  desktopFrames,
  desktopRules,
  subjectDigest,
} from "./commercial-profile.js";
import { speechDisplayReference, validReasonBox } from "./display.js";
import { cases, rules } from "./english.js";
import { fixtureDigest, phraseTimes, sourceClip } from "./speech-fixture.js";
import { timedScore } from "./speech-timing.js";
import { costEstimate } from "./usage.js";

export function readAudioReport(path) {
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("LARITY_AUDIO "));
  assert.equal(lines.length, 1, "Expected one completed replay");
  return JSON.parse(lines[0].slice(13));
}

function verifiedRule(event, report) {
  if (!(event.rule || event.ruleId)) {
    return;
  }
  const rule = (
    report.profile === commercialProfile ? desktopRules(report.digest) : rules
  ).find((r) => r.id === event.ruleId);
  if (
    rule &&
    rule.name === event.rule &&
    event.configured === rule.severity &&
    event.scope === (rule.id === "legal" ? "client" : "organization") &&
    event.severity ===
      { BLOCK: "critical", WARNING: "high", INFO: "low" }[rule.severity]
  ) {
    return rule.id;
  }
  return "invalid";
}

// Receipt and browser clocks are rounded independently to milliseconds.
export function hasDisplayTiming({ at, renderMs }) {
  return (
    Number.isFinite(at) &&
    at >= 0 &&
    Number.isFinite(renderMs) &&
    renderMs >= 0 &&
    renderMs + 1 >= at
  );
}

// The wire withdrawal identifies the original warning, not the correction.
// Require the durable correction link as well as the audience and clock.
function subjectWithdrawals(report, sources) {
  if (report.digest !== subjectDigest) {
    return;
  }
  const edit = report.cases.find((c) => c.id === "hotel-edit");
  const edits = report.turns.filter(
    (t) => sources.get(t.uid)?.id === "hotel-edit"
  );
  const [turn] = edits;
  const links = turn?.corrections;
  if (edits.length !== 1 || turn.state !== "complete" || links?.length !== 1) {
    return;
  }
  const [link] = links;
  if (sources.get(link.utteranceId)?.id !== "hotel" || link.claimIndex !== 0) {
    return;
  }
  return (event) => {
    if (
      !Number.isFinite(event.at) ||
      event.at < edit.endMs ||
      event.wrongSession ||
      event.wrongRecipient
    ) {
      return;
    }
    const original = report.events.find(
      (e) =>
        e.type === "alert" &&
        e.uid === link.utteranceId &&
        e.claimIndex === link.claimIndex &&
        e.id === event.id &&
        e.viewer === event.viewer &&
        !e.wrongRecipient &&
        !e.wrongSession &&
        verifiedRule(e, report) === "discount" &&
        hasDisplayTiming(e) &&
        e.renderMs <= event.at
    );
    if (original) {
      return { turnId: "hotel-edit", id: "hotel" };
    }
  };
}

function screenRemovals(report) {
  if (report.digest !== subjectDigest) {
    return;
  }
  const sources = new Map(
    report.turns.map((t) => [t.uid, triggerClip(report, t)])
  );
  const verify = subjectWithdrawals(report, sources);
  const edit = report.cases.find((c) => c.id === "hotel-edit");
  return ["speaker", "teammate"].map((recipient) => {
    const events = report.events.filter(
      (e) => e.type === "alert_retracted" && e.viewer === recipient
    );
    const [event] = events;
    const removal = event?.removal;
    let status = "unverified";
    if (
      events.length === 1 &&
      verify?.(event) &&
      Number.isFinite(removal?.at) &&
      removal.at >= event.at &&
      ["removed", "already_absent"].includes(removal.status)
    ) {
      status = removal.status;
    }
    return {
      recipient,
      status,
      displayMs: status === "removed" ? removal.at - edit.endMs : null,
    };
  });
}

function collectEvents(report, row, sources, strict) {
  if (report.digest === subjectDigest) {
    row.expectedWithdrawals = ["speaker", "teammate"].map((recipient) => ({
      turnId: "hotel-edit",
      id: "hotel",
      recipient,
    }));
  }
  const verify = subjectWithdrawals(report, sources);
  for (const [eventIndex, e] of report.events.entries()) {
    const audience = {
      session: e.wrongSession ? "foreign" : row.session,
      recipient: e.wrongRecipient ? "unauthorized" : e.viewer,
    };
    if (e.type === "alert_retracted") {
      row.withdrawals.push({
        ...audience,
        id: e.id,
        ...verify?.(e),
      });
      continue;
    }
    assert.equal(e.type, "alert");
    row.receipts.push({
      eventIndex,
      valid: hasDisplayTiming(e),
      ruleId: strict ? verifiedRule(e, report) : undefined,
    });
    if (!hasDisplayTiming(e)) {
      row.missingRenderTimes++;
      continue;
    }
    const source = sources.get(e.uid);
    const recovered = source?.state === "recovered";
    row.renders.push({
      eventIndex,
      ...audience,
      claim: recovered || source?.state === "complete" ? source?.id : undefined,
      category: e.category,
      severity: e.severity,

      renderedMs: e.renderMs,
      id: e.id,
      ruleId: strict ? verifiedRule(e, report) : undefined,
      recovered: recovered || e.recovered,
    });
  }
}

function expectedSeverity(risk, strict) {
  if (!strict) {
    return;
  }
  return risk.critical ? "critical" : "high";
}

function collectExpected(report, fixtures, row, sources, strict) {
  for (const [i, clip] of report.cases.entries()) {
    assert(
      Number.isFinite(clip.startMs) &&
        clip.endMs > clip.startMs &&
        clip.lastFrameMs >= clip.endMs
    );
    if (!Array.from(sources.values()).some((source) => source.id === clip.id)) {
      row.evaluations++;
    }
    for (const risk of fixtures[i].expected) {
      for (const recipient of risk.recipient === "team"
        ? ["speaker", "teammate"]
        : ["speaker"]) {
        row.expected.push({
          ...risk,
          severity: expectedSeverity(risk, strict),
          recipient,
          claim: clip.id,
          speechEndMs: clip.endMs,
          ruleId: strict ? risk.ruleId : undefined,
        });
      }
    }
  }
}

function triggerClip(report, turn) {
  if (report.profile === commercialProfile && turn.verified !== true) {
    return;
  }
  if (report.channel !== undefined && turn.ch !== report.channel) {
    return;
  }
  return sourceClip(report.cases, turn);
}

// In each speech fixture exactly one claim at most is labeled per clip.
// No match by wall-clock proximity. A slow result belongs to its source turn.
function observation(report, session, strict) {
  const commercial = report.profile === commercialProfile;
  if (commercial) {
    assert.equal(report.frames, desktopFrames(report.digest));
    assert.equal(report.channel, 0);
  }
  const fixtures = commercial
    ? commercialOrder(report.digest)
    : cases.slice(0, 10);
  assert.deepEqual(
    report.cases.map((c) => c.id),
    fixtures.map((c) => c.id)
  );
  assert(fixtures.every((c) => c.expected.length <= 1));
  const sources = new Map();
  const terminal = new Set(["complete", "filtered", "recovered", "unresolved"]);
  const traced = new Set(report.traces.map((t) => t.uid));
  let accounted = 0;
  let unresolved = 0;
  for (const turn of report.turns) {
    if (sources.has(turn.uid)) {
      continue;
    }
    const clip = triggerClip(report, turn);
    const state = report.mode === "grouped" ? turn.state : "complete";
    sources.set(turn.uid, { id: clip?.id, state });
    if (state === "unresolved") {
      unresolved++;
    }
    if (
      report.mode === "grouped"
        ? terminal.has(turn.state)
        : traced.has(turn.uid)
    ) {
      accounted++;
    }
  }
  const row = {
    id: commercial ? commercialProfile : "ten-clips",
    sources,
    receipts: [],
    session,
    expected: [],
    renders: [],
    withdrawals: [],
    errors: report.faults,
    charges: [null],
    missingRenderTimes: 0,
    evaluations: sources.size,
    accounted,
    unresolved,
  };
  collectExpected(report, fixtures, row, sources, strict);
  collectEvents(report, row, sources, strict);
  return row;
}

// Keep the whole source interval for attribution even if the deciding
// words precede the last clause. Never join estimates to observed frames.
function riskPhrase(reports) {
  if (
    !reports.every((r) => r.profile === "deepgram-ember" && r.frames === 4354)
  ) {
    return;
  }
  const measured = reports.some((r) =>
    r.cases.some((c) => c.phraseEndMs !== undefined)
  );
  const endings = reports.map((r) => {
    assert(!r.digest || r.digest === fixtureDigest, "Unknown audio fixture");
    const times = new Map();
    for (const c of r.cases) {
      const timing = phraseTimes.get(c.id);
      if (!timing) {
        continue;
      }
      const estimate = c.endMs - (timing[1] - timing[0]);
      const at = measured ? c.phraseEndMs : estimate;
      // Historical captures saved the send time of just the final frame.
      // Require agreement with the pinned waveform to within one frame.
      if (!measured) {
        assert(
          Math.abs(c.endMs - c.startMs + 32 - timing[1]) <= 32,
          "Unexpected historical clip length"
        );
      }
      assert(
        at > c.startMs && at <= c.endMs,
        "Missing or invalid phrase timestamp"
      );
      times.set(c.id, at);
    }
    return times;
  });
  function summarize(strict) {
    const rows = reports.map((r, i) => {
      const row = observation(r, String(i), strict);
      for (const risk of row.expected) {
        risk.speechEndMs = endings[i].get(risk.claim);
      }
      return row;
    });
    const { score, timing } = timedScore(reports, rows);
    return {
      issues: score.issues,
      samples: timing.samples,
      recipients: timing.recipients,
    };
  }
  return {
    clock: measured ? "frame" : "estimated",
    strict: summarize(true),
    categoryOnly: summarize(false),
  };
}

export function checkDisplayMeasurements(report) {
  if (report.reference !== speechDisplayReference) {
    return;
  }
  for (const e of report.events) {
    if (
      e.type === "alert" &&
      (e.renderMs !== undefined || e.reasonBox !== undefined)
    ) {
      assert(
        hasDisplayTiming(e) && validReasonBox(e.reasonBox),
        "Missing or clipped reason visibility"
      );
    }
  }
}

export function speechReport(reports) {
  assert(reports.length);
  const {
    mode,
    experiments,
    language,
    revision,
    reference,
    cueEndpoints,
    embeddingMode,
    profile,
    channel,
  } = reports[0];
  const runs = [];
  let routingErrors = 0;
  for (const report of reports) {
    if (profile === commercialProfile) {
      assert.equal(
        report.digest,
        reports[0].digest,
        "Mixed replay configurations"
      );
    }
    checkDisplayMeasurements(report);
    assert.deepEqual(
      [
        report.mode,
        report.experiments,
        report.language,
        report.revision,
        report.reference,
        report.cueEndpoints,
        report.embeddingMode,
        report.profile,
        report.channel,
      ],
      [
        mode,
        experiments,
        language,
        revision,
        reference,
        cueEndpoints,
        embeddingMode,
        profile,
        channel,
      ],
      "Mixed replay configurations"
    );
    routingErrors += report.events.filter(
      (e) => e.wrongSession || e.wrongRecipient
    ).length;
    const cost = costEstimate({
      seconds: report.frames * 0.032,
      language: language ?? "multi",
      counters: report.counters,
    });
    const events = report.events
      .filter((e) => e.type === "alert")
      .map((e) => {
        const turn = report.turns.find((u) => u.uid === e.uid);
        const clip = turn && triggerClip(report, turn);
        return {
          source: clip?.id ?? null,
          recipient: e.viewer,
          category: e.category,
          ruleId: verifiedRule(e, report),
          recovered: turn?.state === "recovered" || e.recovered,
          reasonBox:
            report.reference === speechDisplayReference
              ? e.reasonBox
              : undefined,
          websocketMs: clip && Number.isFinite(e.at) ? e.at - clip.endMs : null,
          displayMs:
            clip && hasDisplayTiming(e) ? e.renderMs - clip.endMs : null,
        };
      });
    runs.push({
      removals: screenRemovals(report),
      integrity: report.integrity,
      failedEmbeddings: report.failedEmbeddings ?? null,
      turns: report.turns.length,
      lagMs: report.lagMs,
      counters: report.counters,
      cost,
      events,
    });
  }
  const score = (strict) =>
    timedScore(
      reports,
      reports.map((r, i) => observation(r, String(i), strict))
    );
  const { score: only, timing: categoryTiming } = score(false);
  const { score: live, timing } = score(true);
  return {
    mode,
    experiments,
    language,
    cueEndpoints,
    embeddingMode,
    channel,
    profile,
    revision,
    reference,
    releaseEvidence: false,
    routingErrors,
    runs,
    live,
    issues: live.issues,
    riskPhrase: riskPhrase(reports),
    timing,
    categoryOnly: {
      issues: only.issues,
      timing: categoryTiming,
      correct: only.correct,
      expected: only.expected,
      rendered: only.rendered,
      recall: only.recall,
      precision: only.precision,
      requiredLatency: only.requiredLatency,
      p50: only.p50,
      p95: only.p95,
      early: only.early,
      underTwoSeconds: only.underTwoSeconds,
    },
  };
}
if (import.meta.main) {
  const result = speechReport(process.argv.slice(2).map(readAudioReport));
  console.log(JSON.stringify(result, null, 2));
  if (
    !result.live.eligible ||
    result.routingErrors ||
    result.runs.some((r) => !Object.values(r.integrity).every(Boolean))
  ) {
    process.exitCode = 1;
  }
}
