import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { miniLMTopicThreshold } from "../../../packages/meeting-mode/src/topic/minilm";
import {
  cosineSimilarity,
  updateCentroid,
} from "../../../packages/meeting-mode/src/topic/similarity";
import { startMiniLM } from "./minilm.js";
import { readAudioReport } from "./speech-report.js";

// Offline sensitivity analysis. The topic manager sees pre-merge utterances.
// This reconstruction uses durable first revisions and cannot identify a
// correct production threshold without independent topic labels.
export function partition(vectors, threshold, starts = []) {
  const groups = [];
  let prior;
  if (threshold === "adaptive") {
    assert.equal(vectors.length, starts.length);
  }
  for (const [index, vector] of vectors.entries()) {
    const at = starts[index];
    let best;
    let score = -1;
    for (const group of groups) {
      const candidate = cosineSimilarity(group.centroid, vector);
      const floor =
        threshold === "adaptive"
          ? miniLMTopicThreshold(group.id, at, prior)
          : threshold;
      if (candidate >= floor && candidate > score) {
        score = candidate;
        best = group;
      }
    }
    if (best) {
      best.centroid = updateCentroid(best.centroid, vector, best.size);
      best.size++;
    } else {
      best = { id: String(groups.length), centroid: vector, size: 1 };
      groups.push(best);
    }
    prior = { id: best.id, at };
  }
  return {
    threshold,
    groups: groups.length,
    singletons: groups.filter((g) => g.size === 1).length,
    largest: Math.max(0, ...groups.map((g) => g.size)),
  };
}

// A control is relevant evidence for retrieval even when no alert is warranted.
export function rankWindow(turns, query, window) {
  const ranked = turns
    .map((turn) => ({
      midpoint: turn.midpoint,
      score: Math.max(
        cosineSimilarity(turn.vector, query),
        ...(turn.children ?? []).map((v) => cosineSimilarity(v, query))
      ),
    }))
    .sort((a, b) => b.score - a.score);
  const match = ranked.findIndex(
    ({ midpoint }) =>
      midpoint >= window.start * 1000 && midpoint < window.end * 1000
  );
  return {
    start: window.start,
    end: window.end,
    rank: match < 0 ? null : match + 1,
    topScore: ranked.length ? Number(ranked[0].score.toFixed(4)) : null,
  };
}

// Exploratory only. Use already spoken context without looking ahead.
export function trailingText(turns, index) {
  return turns
    .slice(Math.max(0, index - 2), index + 1)
    .map((t) => t.text)
    .join(" ");
}

const wordBoundary = /\s+/u;

async function evaluate(report, labels, request) {
  assert.equal(report.profile, "reviewed-meeting");
  assert.equal(report.channel, 1);
  assert.equal(report.embeddingMode, "minilm");
  assert.equal(report.integrity.localEmbeddings, true);
  const origin = report.cases[0].first * 32;
  const turns = [];
  const embed = (text) => request(text, AbortSignal.timeout(1500));
  for (const turn of report.turns) {
    if (turn.ch !== 1 || turn.revision !== 1 || !turn.text.trim()) {
      continue;
    }
    turns.push({
      text: turn.text,
      start: turn.startMs,
      midpoint: turn.startMs + turn.durationMs / 2 - origin,
      vector: await embed(turn.text),
    });
  }
  assert(turns.length);
  turns.sort((a, b) => a.start - b.start);
  const contextual = [];
  const sentences = [];
  let extraEmbeddings = 0;
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  for (const [index, turn] of turns.entries()) {
    const children = [];
    for (const { segment } of segmenter.segment(turn.text)) {
      const text = segment.trim();
      if (text !== turn.text.trim() && text.split(wordBoundary).length >= 5) {
        children.push(await embed(text));
        extraEmbeddings++;
      }
    }
    sentences.push({ ...turn, children });
    contextual.push({
      midpoint: turn.midpoint,
      vector: await embed(trailingText(turns, index)),
    });
  }
  const queries = [];
  for (const group of ["expected", "controls"]) {
    for (const window of labels[group]) {
      const query = await embed(window.reason);
      const contextRank = rankWindow(contextual, query, window).rank;
      const sentenceRank = rankWindow(sentences, query, window).rank;
      queries.push({
        group,
        sentenceRank,
        ...rankWindow(turns, query, window),
        contextRank,
      });
    }
  }
  return {
    releaseEvidence: false,
    method:
      "Offline re-embedding of original remote turns. Rank each prewritten label reason against all turns by cosine similarity. A hit requires a turn midpoint in the labeled window. Broad and overlapping windows can inflate this diagnostic. No live alert or topic accuracy is inferred.",
    turns: turns.length,
    top1: queries.filter(({ rank }) => rank === 1).length,
    top3: queries.filter(({ rank }) => rank !== null && rank <= 3).length,
    adaptiveTopics: partition(
      turns.map((t) => t.vector),
      "adaptive",
      turns.map((t) => t.start)
    ),
    exploratorySentences: {
      method:
        "Maximum cosine of full turn or constituent sentences with at least five words, one rank per turn. Offline only.",
      extraEmbeddings,
      top1: queries.filter((q) => q.sentenceRank === 1).length,
      top3: queries.filter(
        (q) => q.sentenceRank !== null && q.sentenceRank <= 3
      ).length,
    },
    exploratoryContext: {
      method:
        "After observing the single-turn result, re-embed each turn with up to two preceding turns. Score using only the newest midpoint. Offline only.",
      top1: queries.filter(({ contextRank }) => contextRank === 1).length,
      top3: queries.filter(
        ({ contextRank }) => contextRank !== null && contextRank <= 3
      ).length,
    },
    queries,
    topicSensitivity: [0.35, 0.45, 0.55, 0.65].map((threshold) =>
      partition(
        turns.map((t) => t.vector),
        threshold
      )
    ),
  };
}

if (import.meta.main) {
  const report = readAudioReport(process.argv[2]);
  const read = (name) =>
    JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../.audit/alerts", name),
        "utf8"
      )
    );
  const reference = read("engineering-review-integrated.json");
  assert.equal(report.digest, reference.digest);
  const labels = read("engineering-review-labels.json");
  const mini = await startMiniLM(process.env.REPLAY_MINILM_DIR);
  try {
    console.log(
      JSON.stringify(await evaluate(report, labels, mini.request), null, 2)
    );
  } finally {
    mini.close();
  }
}
