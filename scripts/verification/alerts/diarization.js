import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readAudioReport } from "./speech-report.js";

const anonymousSlot = /^[A-Z]$/;

// Zoom gallery labels have no ordinal relationship with Deepgram clusters.
// Maximize agreement globally. One cluster can only represent one person.
// This small, offline scoring fixture has nine reference speakers.
function match(rows, clusters) {
  assert(rows.length <= 12, "This scorer is for small gallery meetings");
  const states = new Map([["-".repeat(rows.length), { score: 0, pairs: [] }]]);
  for (const cluster of clusters) {
    for (const [used, { score, pairs }] of [...states]) {
      for (const [i, row] of rows.entries()) {
        const weight = row.clusters[cluster];
        if (used[i] === "x" || !weight) {
          continue;
        }
        const next = `${used.slice(0, i)}x${used.slice(i + 1)}`;
        if ((states.get(next)?.score ?? 0) < score + weight) {
          states.set(next, {
            score: score + weight,
            pairs: [...pairs, [i, cluster]],
          });
        }
      }
    }
  }
  const best = Array.from(states.values()).reduce((a, b) =>
    a.score > b.score ? a : b
  );
  for (const [i, cluster] of best.pairs) {
    rows[i].matched = cluster;
    rows[i].correctMs = rows[i].clusters[cluster];
  }
  return best.score;
}
function audible(pcm, time, step, rms) {
  const first = (time - step / 2) * 32;
  const last = (time + step / 2) * 32;
  let energy = 0;
  for (let i = first; i < last; i += 2) {
    energy += pcm.readInt16LE(i) ** 2;
  }
  return energy >= (rms * rms * (last - first)) / 2;
}
function measure(row, turns, t, step, clusters) {
  row.voicedMs += step;
  const active = turns.filter(
    (turn) => turn.startMs <= t && t < turn.startMs + turn.durationMs
  );
  if (active.length > 1) {
    row.overlapMs += step;
    return;
  }
  const indices = active[0]?.diarization;
  if (
    indices?.length !== 1 ||
    !Number.isInteger(indices[0]) ||
    indices[0] < 1000 ||
    indices[0] >= 1999
  ) {
    row.uncoveredMs += step;
    return;
  }
  const [cluster] = indices;
  row.clusters[cluster] = (row.clusters[cluster] ?? 0) + step;
  row.coveredMs += step;
  clusters.add(cluster);
  return active[0];
}
function blank() {
  return {
    voicedMs: 0,
    coveredMs: 0,
    uncoveredMs: 0,
    overlapMs: 0,
    correctMs: 0,
    matched: null,
    clusters: {},
  };
}
const fraction = (n, d) => (d ? Number((n / d).toFixed(5)) : null);

// Confirmation fixes a cluster to a specific person. The optimal assignment
// used to score anonymous diarization can hide a wrong name on that cluster.
export function scoreAssignment({ bySpeaker }, slot, index) {
  assert(anonymousSlot.test(slot) && Object.hasOwn(bySpeaker, slot));
  assert(
    index === null || (Number.isInteger(index) && index >= 1000 && index < 1999)
  );
  const assignedMs = Object.values(bySpeaker).reduce(
    (sum, row) => sum + (row.clusters[index] ?? 0),
    0
  );
  const row = bySpeaker[slot];
  const correctMs = row.clusters[index] ?? 0;
  return {
    assignedMs,
    correctMs,
    incorrectMs: assignedMs - correctMs,
    missedMs: row.voicedMs - correctMs,
    precision: fraction(correctMs, assignedMs),
    recall: fraction(correctMs, row.voicedMs),
  };
}

// Use the final saved contact on each turn. Counting all of a cluster
// as named would miss cases where disputed speech was withheld.
export function latestNamedTurns(report) {
  const latest = new Map();
  for (const t of report.turns) {
    if (t.ch !== 1) {
      continue;
    }
    assert(t.uid && Number.isSafeInteger(t.revision) && t.revision > 0);
    assert(
      t.namedIndex === null ||
        (Number.isInteger(t.namedIndex) &&
          t.namedIndex >= 1000 &&
          t.namedIndex < 1999 &&
          t.diarization?.length === 1 &&
          t.diarization[0] === t.namedIndex),
      "Missing or conflicting named-speaker observation"
    );
    if ((latest.get(t.uid)?.revision ?? 0) < t.revision) {
      latest.set(t.uid, t);
    }
  }
  return [...latest.values()];
}

export function scoreNamedSpeech({ pcm, report, gallery }, onCovered) {
  const turns = latestNamedTurns(report).map((t) => ({
    ...t,
    revision: 1,
    diarization: t.namedIndex === null ? [] : [t.namedIndex],
  }));
  const { bySpeaker } = scoreDiarization(
    {
      pcm,
      report: { ...report, turns },
      gallery,
    },
    onCovered
  );
  return { bySpeaker };
}

export function scoreDiarization({ pcm, report, gallery }, onCovered) {
  assert.equal(report.profile, "reviewed-meeting");
  assert.equal(report.cases.length, 1);
  assert.equal(createHash("sha256").update(pcm).digest("hex"), report.digest);
  const origin = report.cases[0].first * 32;
  const turns = report.turns.filter((t) => t.revision === 1 && t.ch === 1);
  const clusters = new Set();
  const bySpeaker = new Map();
  const { sampleIntervalMs: step, edgeExclusionMs: edge, minRms } = gallery;
  assert(
    Number.isInteger(step) &&
      step > 0 &&
      step % 2 === 0 &&
      edge >= step / 2 &&
      minRms > 0
  );
  let prev = 0;
  for (const [start, end, id] of gallery.periods) {
    assert(
      start >= prev &&
        end > start &&
        end * 32_000 <= pcm.length &&
        anonymousSlot.test(id)
    );
    prev = end;
    const row = bySpeaker.get(id) ?? blank();
    bySpeaker.set(id, row);
    const last = Math.round(end * 1000) - edge;
    for (let t = Math.round(start * 1000) + edge; t <= last; t += step) {
      if (audible(pcm, t, step, minRms)) {
        const turn = measure(row, turns, t + origin, step, clusters);
        if (turn) {
          onCovered?.(turn.uid, id, step);
        }
      }
    }
  }
  const rows = Array.from(bySpeaker.values());
  const sum = (key) => rows.reduce((s, r) => s + r[key], 0);
  const correctMs = match(rows, clusters);
  const coveredMs = sum("coveredMs");
  const voicedMs = sum("voicedMs");
  return {
    releaseEvidence: false,
    digest: report.digest,
    edgeExclusionMs: edge,
    sampleIntervalMs: step,
    referenceSpeakers: rows.length,
    coveredClusters: clusters.size,
    voicedMs,
    coveredMs,
    uncoveredMs: sum("uncoveredMs"),
    overlapMs: sum("overlapMs"),
    correctMs,
    confusedMs: coveredMs - correctMs,
    agreementOnCovered: fraction(correctMs, coveredMs),
    agreementOnVoiced: fraction(correctMs, voicedMs),
    bySpeaker: Object.fromEntries(bySpeaker),
  };
}

// Reference slots follow the frozen introduction order, never the order
// of model guesses. A missed introduction must still contribute missed time.
export function scoreSpeakerReplay(input, slots) {
  const { report } = input;
  const { deliveryPassed, unexpected, observations } = report.names;
  assert(slots.length && new Set(slots).size === slots.length);
  assert.equal(observations.length, slots.length);
  const { bySpeaker, ...anonymous } = scoreDiarization(input);
  const applied = scoreNamedSpeech(input);
  return {
    releaseEvidence: false,
    anonymous,
    deliveryPassed,
    unexpected,
    assignments: observations.map(
      ({ index, accepted, persisted, channels }, i) => {
        const label = slots[i];
        return {
          label,
          index,
          accepted,
          persisted,
          viewers: channels,
          raw: scoreAssignment({ bySpeaker }, label, index),
          actual: scoreAssignment(applied, label, index),
        };
      }
    ),
  };
}
if (import.meta.main) {
  const [log, audio, labels, ...slots] = process.argv.slice(2);
  const input = {
    pcm: readFileSync(audio),
    report: readAudioReport(log),
    gallery: JSON.parse(readFileSync(labels, "utf8")),
  };
  const result = slots.length
    ? scoreSpeakerReplay(input, slots)
    : scoreDiarization(input);
  console.log(JSON.stringify(result, null, 2));
}
