import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  latestNamedTurns,
  scoreAssignment,
  scoreNamedSpeech,
} from "./diarization.js";
import { readAudioReport } from "./speech-report.js";

const anonymousSlot = /^[A-Z]$/;
const sampleMs = 1 / 16;
const end = (turn) => turn.startMs + turn.durationMs;
function cluster(turn) {
  const ids = turn?.diarization;
  if (
    ids?.length === 1 &&
    Number.isInteger(ids[0]) &&
    ids[0] >= 1000 &&
    ids[0] < 1999
  ) {
    return ids[0];
  }
}

// Future speech is essential. Never use this flag for live routing or reassignment.
function boundaryWait(turns, i, seen) {
  const turn = turns[i];
  const before = cluster(turns[i - 1]),
    next = cluster(turns[i + 1]);
  if (
    !before ||
    before === turn.namedIndex ||
    !next ||
    seen.has(next) ||
    Math.abs(end(turns[i - 1]) - turn.startMs) > sampleMs
  ) {
    return;
  }
  let length = 0;
  for (let j = i + 1; j < turns.length && cluster(turns[j]) === next; j++) {
    length += turns[j].durationMs;
    if (length > turn.durationMs) {
      const wait = end(turns[j]) - end(turn);
      return wait >= 0 ? wait : undefined;
    }
  }
}

function flags(turns) {
  const seen = new Set();
  const waits = new Map();
  for (const [i, turn] of turns.entries()) {
    assert(
      Number.isFinite(turn.startMs) &&
        Number.isFinite(turn.durationMs) &&
        turn.durationMs >= 0
    );
    if (
      turn.namedIndex !== null &&
      turn.durationMs > 0 &&
      seen.has(turn.namedIndex)
    ) {
      const wait = boundaryWait(turns, i, seen);
      if (wait !== undefined) {
        waits.set(turn.uid, wait);
      }
    }
    seen.add(cluster(turn));
  }
  return waits;
}

// A turn may straddle a label change even though the edge exclusion leaves
// scored speech on only one side. Keep these counts separate.
function spansLabels(turn, label, { report, gallery }) {
  const origin = report.cases[0].first * 32;
  const slots = new Set();
  for (const [start, stop, slot] of gallery.periods) {
    if (
      start * 1000 + origin < end(turn) &&
      stop * 1000 + origin > turn.startMs
    ) {
      slots.add(slot);
    }
  }
  return slots.size > 1 && slots.has(label);
}

function summary(label, index, { input, turns, waits, bins, applied }) {
  const before = scoreAssignment(applied, label, index);
  const result = {
    label,
    before,
    flaggedTurns: 0,
    unscoredFlaggedTurns: 0,
    flaggedCorrectMs: 0,
    flaggedIncorrectMs: 0,
    minWaitMs: null,
    maxWaitMs: null,
    unflaggedMixedVoicedTurns: 0,
    unflaggedMixedGalleryTurns: 0,
    unflaggedMixedGalleryIncorrectMs: 0,
  };
  for (const turn of turns) {
    if (index === null || turn.namedIndex !== index) {
      continue;
    }
    const { bySlot, total } = bins.get(turn.uid) ?? {
      bySlot: new Map(),
      total: 0,
    };
    const correct = bySlot.get(label) ?? 0;
    const wrong = total - correct;
    const wait = waits.get(turn.uid);
    if (wait !== undefined) {
      result.flaggedTurns++;
      result.unscoredFlaggedTurns += Number(total === 0);
      result.flaggedCorrectMs += correct;
      result.flaggedIncorrectMs += wrong;
      result.minWaitMs = Math.min(result.minWaitMs ?? wait, wait);
      result.maxWaitMs = Math.max(result.maxWaitMs ?? wait, wait);
    } else if (wrong) {
      result.unflaggedMixedVoicedTurns += Number(correct > 0);
      if (spansLabels(turn, label, input)) {
        result.unflaggedMixedGalleryTurns++;
        result.unflaggedMixedGalleryIncorrectMs += wrong;
      }
    }
  }
  return {
    ...result,
    fractionOfIncorrectFlagged: before.incorrectMs
      ? Number((result.flaggedIncorrectMs / before.incorrectMs).toFixed(5))
      : null,
  };
}

export function scoreSpeakerBoundaries(input, slots) {
  const { observations } = input.report.names;
  assert(
    slots.length &&
      observations.length === slots.length &&
      new Set(slots).size === slots.length
  );
  assert(slots.every((s) => typeof s === "string" && anonymousSlot.test(s)));
  const turns = latestNamedTurns(input.report).sort(
    (a, b) => a.startMs - b.startMs
  );
  const waits = flags(turns);
  const bins = new Map();
  const applied = scoreNamedSpeech(input, (id, slot, ms) => {
    const row = bins.get(id) ?? { bySlot: new Map(), total: 0 };
    row.bySlot.set(slot, (row.bySlot.get(slot) ?? 0) + ms);
    row.total += ms;
    bins.set(id, row);
  });
  const data = { input, turns, waits, bins, applied };
  return {
    releaseEvidence: false,
    assignments: observations.map(({ index }, i) =>
      summary(slots[i], index, data)
    ),
  };
}

if (import.meta.main) {
  try {
    const [log, audio, labels, ...slots] = process.argv.slice(2);
    const input = {
      pcm: readFileSync(audio),
      report: readAudioReport(log),
      gallery: JSON.parse(readFileSync(labels, "utf8")),
    };
    console.log(JSON.stringify(scoreSpeakerBoundaries(input, slots), null, 2));
  } catch {
    console.error(
      "Unable to score named boundaries. Check the private inputs and anonymous reference letters."
    );
    process.exitCode = 1;
  }
}
