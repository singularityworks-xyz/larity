import { alertSwitches } from "../packages/db/src/alert-profile";

// Pin non-secret settings on every service. These take precedence over stale
// secret bundles from another rollout. Use the same values for admission.
const grouped = {
  LIVE_ALERT_MODE: "grouped",
  LIVE_AI_PROVIDER: "meta",
  LIVE_TIER2_PROVIDER: "",
  TIER2_REASONING_EFFORT: "low",
  LIVE_PIPELINE_CONCURRENCY: "2",
  SPECULATIVE_ENABLED: "false",
  DEEPGRAM_STREAM_LANGUAGE: "en",
  DEEPGRAM_ENDPOINTING_MS: "180",
  DEEPGRAM_NO_DELAY: "true",
  DEEPGRAM_CUE_ENDPOINTS: "false",
  DEEPGRAM_DIARIZE_MIC: "true",
  DEEPGRAM_UTTERANCE_END_MS: "1000",
  MERGE_PUBLISH_GAP_MS: "250",
  MERGE_GROUPING_MS: "5000",
  GENERALCOMPUTE_TIER2_TIMEOUT_MS: "3000",
  MAX_CONNECTIONS: "100",
};
export function alertSettings(env) {
  const mode = env.LIVE_ALERT_MODE || "baseline";
  if (mode === "baseline") {
    return { LIVE_ALERT_MODE: mode, ...alertSwitches(env) };
  }
  if (mode !== "grouped") {
    throw new Error("Only baseline and grouped can serve production alerts");
  }
  if (
    env.LIVE_AI_PROVIDER !== "meta" ||
    env.DEEPGRAM_STREAM_LANGUAGE !== "en"
  ) {
    throw new Error(
      "Explicitly select Meta and English for the grouped release"
    );
  }
  const settings = { ...grouped, ...alertSwitches(env) };
  if (env.DEEPGRAM_CUE_ENDPOINTS === "true") {
    settings.DEEPGRAM_CUE_ENDPOINTS = "true";
  }
  for (const [key, value] of Object.entries(settings)) {
    if (env[key] && env[key] !== value) {
      throw new Error(`Unverified grouped configuration for ${key}`);
    }
  }
  return settings;
}
