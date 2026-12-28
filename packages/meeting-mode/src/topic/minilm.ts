// These cutoffs are specific to the normalized all-MiniLM-L6-v2 INT8 export.
// A topic continuation can be weaker than evidence for a past commitment.
export const miniLMThresholds = {
  continuation: 0.35,
  topicReturn: 0.45,
  commitment: 0.45,
} as const;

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
