// These cutoffs are specific to the normalized all-MiniLM-L6-v2 INT8 export.
// A topic continuation can be weaker than evidence for a past commitment.
export const miniLMThresholds = {
  continuation: 0.35,
  topicReturn: 0.45,
  commitment: 0.45,
} as const;

const words = /[a-z0-9]+/gu;
const filler = new Set(
  "about after again also before been being could does from have here just like more need should some that their there these they this those what when where which will with would your".split(
    " "
  )
);

// A small lexical tie-breaker for entities, terms and inflections. Only rank
// already eligible evidence. Never use this score as confidence or authority.
export function miniLMRanker(query: string) {
  const terms = new Set(
    (query.toLowerCase().match(words) ?? [])
      .filter((word) => word.length >= 4 && !filler.has(word))
      .map((word) => word.slice(0, 6))
  );
  return (cosine: number, text: string) => {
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

export function miniLMTopicThreshold(
  id: string,
  at: number,
  prior?: { id: string; at: number }
) {
  const adjacent =
    prior?.id === id && at >= prior.at && at - prior.at <= 30_000;
  return adjacent
    ? miniLMThresholds.continuation
    : miniLMThresholds.topicReturn;
}
