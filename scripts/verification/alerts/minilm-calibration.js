import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { miniLMThresholds } from "../../../packages/meeting-mode/src/topic/minilm";
import { cosineSimilarity } from "../../../packages/meeting-mode/src/topic/similarity";
import { startMiniLM } from "./minilm.js";

// Rejected lexical ranking experiment. Retained for reproducibility.
const words = /[a-z0-9]+/gu;
const filler = new Set(
  "about after again also before been being could does from have here just like more need should some that their there these they this those what when where which will with would your".split(
    " "
  )
);

// A small lexical tie-breaker for entities, terms and inflections. Only rank
// already eligible evidence. Never use this score as confidence or authority.
function miniLMRanker(query) {
  const terms = new Set(
    (query.toLowerCase().match(words) ?? [])
      .filter((word) => word.length >= 4 && !filler.has(word))
      .map((word) => word.slice(0, 6))
  );
  return (cosine, text) => {
    if (!terms.size) {
      return cosine;
    }
    const candidate = new Set(
      (text.toLowerCase().match(words) ?? []).map((word) => word.slice(0, 6))
    );
    let shared = 0;
    for (const term of terms) {
      if (candidate.has(term)) {
        shared++;
      }
    }
    return cosine + (0.12 * shared) / terms.size;
  };
}

// One positive per query. Every other statement is a distractor, including
// similar commitments with a different subject, speaker, amount or client.
export function atThreshold(rows, threshold) {
  let tp = 0;
  let fp = 0;
  let top1 = 0;
  let top3 = 0;
  let rerankedTop1 = 0;
  let rerankedTop3 = 0;
  for (const row of rows) {
    const eligible = row
      .filter((hit) => hit.score >= threshold)
      .sort((a, b) => b.score - a.score);
    tp += eligible.filter((hit) => hit.correct).length;
    fp += eligible.filter((hit) => !hit.correct).length;
    top1 += Number(!!eligible[0]?.correct);
    top3 += Number(eligible.slice(0, 3).some((hit) => hit.correct));
    const ranked = eligible.slice(0, 12).sort((a, b) => b.rank - a.rank);
    rerankedTop1 += Number(!!ranked[0]?.correct);
    rerankedTop3 += Number(ranked.slice(0, 3).some((hit) => hit.correct));
  }
  return {
    threshold,
    tp,
    fp,
    fn: rows.length - tp,
    f1: Number(((2 * tp) / (rows.length + tp + fp)).toFixed(4)),
    top1,
    top3,
    rerankedTop1,
    rerankedTop3,
  };
}

async function cases(name, mini) {
  const pairs = readFileSync(
    join(import.meta.dir, `minilm-${name}.txt`),
    "utf8"
  )
    .trim()
    .split("\n")
    .map((line) => line.split("|"));
  assert(pairs.every((pair) => pair.length === 2 && pair.every(Boolean)));
  const embed = (text) => mini.request(text, AbortSignal.timeout(1500));
  const corpus = [];
  for (const [statement] of pairs) {
    corpus.push(await embed(statement));
  }
  const rows = [];
  for (const [index, [, query]] of pairs.entries()) {
    const vector = await embed(query);
    const rank = miniLMRanker(query);
    rows.push(
      corpus.map((v, i) => {
        const score = cosineSimilarity(v, vector);
        return { score, rank: rank(score, pairs[i][0]), correct: index === i };
      })
    );
  }
  const previous = name === "topics" ? 0.65 : 0.8;
  const candidate =
    name === "topics"
      ? miniLMThresholds.continuation
      : miniLMThresholds.commitment;
  return {
    queries: pairs.length,
    before: atThreshold(rows, previous),
    after: atThreshold(rows, candidate),
    noCutoff: atThreshold(rows, -1),
    ...(name === "holdout"
      ? {}
      : {
          sweep: Array.from({ length: 12 }, (_, i) =>
            atThreshold(rows, (25 + i * 5) / 100)
          ),
        }),
  };
}

if (import.meta.main) {
  const mini = await startMiniLM(process.env.REPLAY_MINILM_DIR);
  try {
    const results = {
      releaseEvidence: false,
      method:
        "Synthetic English statement pairs. Sweep 0.25 to 0.80 in steps of 0.05 for topic and commitment F1 separately. Use separate synthetic holdout for commitment retrieval. No production labels. Reranked scores show an offline lexical experiment.",
      topics: await cases("topics", mini),
      commitments: await cases("commitments", mini),
      holdout: await cases("holdout", mini),
    };
    console.log(JSON.stringify(results, null, 2));
  } finally {
    mini.close();
  }
}
