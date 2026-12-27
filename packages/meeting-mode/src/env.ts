export const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export const MERGE_GROUPING_MS = parsePositiveInt(
  process.env.MERGE_GROUPING_MS ?? process.env.MERGE_GAP_MS,
  5000
);

export const MERGE_PUBLISH_GAP_MS = parsePositiveInt(
  process.env.MERGE_PUBLISH_GAP_MS,
  250
);

export const MERGE_GAP_MS = MERGE_GROUPING_MS;

export const LEDGER_SNAPSHOT_DEBOUNCE_MS = parsePositiveInt(
  process.env.LEDGER_SNAPSHOT_DEBOUNCE_MS,
  400
);

export const COST_CAP_CACHE_TTL_MS = parsePositiveInt(
  process.env.COST_CAP_CACHE_TTL_MS,
  500
);

export const LOG_LEVEL = process.env.LOG_LEVEL || "info";

export const PIPELINE_TRACE_PRETTY_JSON =
  process.env.PIPELINE_TRACE_PRETTY_JSON === "true" ||
  process.env.PIPELINE_TRACE_PRETTY_JSON === "1";

export const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

export const GROQ_API_KEY = process.env.GROQ_API_KEY || "";
export const LIVE_ALERT_MODE = process.env.LIVE_ALERT_MODE || "baseline";
export const EMBER_MODEL = "muse-ember-1.1";
export const EMBER_ENABLED = process.env.LIVE_AI_PROVIDER === "meta";
export const META_API_KEY = process.env.META_API_KEY || "";
export const META_BASE_URL = "https://api.meta.ai/v1";
export const GENERALCOMPUTE_API_KEY = process.env.GENERALCOMPUTE_API_KEY || "";
export const GENERALCOMPUTE_BASE_URL =
  process.env.GENERALCOMPUTE_BASE_URL || "https://api.generalcompute.com/v1";
export const GENERALCOMPUTE_TIER2_MODEL =
  process.env.GENERALCOMPUTE_TIER2_MODEL || "gpt-oss-120b";

const tier2TimeoutParsed = Number.parseInt(
  process.env.GENERALCOMPUTE_TIER2_TIMEOUT_MS || "3000",
  10
);

/** General Compute Tier 2 request timeout (`tier2.ts`). Override via `GENERALCOMPUTE_TIER2_TIMEOUT_MS`. Default 3000ms (P2.7: caps per-session FIFO head-of-line blocking; matches docs/TIERING.md). */
export const GENERALCOMPUTE_TIER2_TIMEOUT_MS =
  Number.isFinite(tier2TimeoutParsed) && tier2TimeoutParsed > 0
    ? tier2TimeoutParsed
    : 3000;

export const TIER2_REASONING_EFFORT =
  process.env.TIER2_REASONING_EFFORT || "low";

const liveTier2Provider = process.env.LIVE_TIER2_PROVIDER;
const CLOUDFLARE_ACCOUNT_ID_PATTERN = /^[a-f\d]{32}$/i;

export const LIVE_TIER2_PROVIDER =
  liveTier2Provider === "clef" || liveTier2Provider === "gemini"
    ? liveTier2Provider
    : "generalcompute";

export const CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "";
export const CLOUDFLARE_AUTH_TOKEN = process.env.CLOUDFLARE_AUTH_TOKEN || "";
export const CLEF_TIER2_MODEL = "@cf/cloudflare/clef-flash";

export const LIVE_PIPELINE_CONCURRENCY = Math.min(
  4,
  Math.max(1, parsePositiveInt(process.env.LIVE_PIPELINE_CONCURRENCY, 2))
);

export const GEMINI_TIER4_MODEL =
  process.env.GEMINI_TIER4_MODEL || "gemini-3.5-flash-lite";

const tier4TimeoutParsed = Number.parseInt(
  process.env.GEMINI_TIER4_TIMEOUT_MS || "1500",
  10
);

export const GEMINI_TIER4_TIMEOUT_MS =
  Number.isFinite(tier4TimeoutParsed) && tier4TimeoutParsed > 0
    ? tier4TimeoutParsed
    : 1500;

export const SPECULATIVE_ENABLED =
  process.env.SPECULATIVE_ENABLED === "true" ||
  process.env.SPECULATIVE_ENABLED === "1";

export const LIVE_DECISION_MODEL = EMBER_ENABLED
  ? EMBER_MODEL
  : GEMINI_TIER4_MODEL;
export const LIVE_CLASSIFIER_MODEL = EMBER_ENABLED
  ? EMBER_MODEL
  : GENERALCOMPUTE_TIER2_MODEL;

function validateAlertMode(): void {
  if (!["baseline", "shadow", "grouped"].includes(LIVE_ALERT_MODE)) {
    throw new Error("LIVE_ALERT_MODE must be baseline, shadow or grouped");
  }
  if (process.env.NODE_ENV === "production" && LIVE_ALERT_MODE === "shadow") {
    throw new Error(
      "LIVE_ALERT_MODE=shadow disables alerts and is unsafe in production"
    );
  }
}

export function validateEnv(): void {
  validateAlertMode();
  if (!REDIS_URL) {
    throw new Error("REDIS_URL is required");
  }
  if (liveTier2Provider && liveTier2Provider !== LIVE_TIER2_PROVIDER) {
    throw new Error(
      "LIVE_TIER2_PROVIDER must be generalcompute, gemini, or clef"
    );
  }
  if (EMBER_ENABLED && LIVE_TIER2_PROVIDER !== "generalcompute") {
    throw new Error(
      "LIVE_AI_PROVIDER=meta selects Ember for both decisions and classification. Unset LIVE_TIER2_PROVIDER."
    );
  }
  const isDev = process.env.NODE_ENV !== "production";
  if (!GEMINI_API_KEY) {
    if (isDev) {
      console.warn(
        "[meeting-mode] GEMINI_API_KEY not set — AI features disabled"
      );
    } else {
      throw new Error(
        "GEMINI_API_KEY is required for meeting intelligence (topics, embeddings, Tier 4)"
      );
    }
  }
  if (EMBER_ENABLED && !META_API_KEY) {
    throw new Error("META_API_KEY is required for LIVE_AI_PROVIDER=meta");
  }
  if (
    !EMBER_ENABLED &&
    LIVE_TIER2_PROVIDER === "generalcompute" &&
    !GENERALCOMPUTE_API_KEY
  ) {
    if (isDev) {
      console.warn(
        "[meeting-mode] GENERALCOMPUTE_API_KEY not set — Tier 2 classification disabled"
      );
    } else {
      throw new Error(
        "GENERALCOMPUTE_API_KEY is required for Tier 2 classification (meeting-mode)"
      );
    }
  }
  if (
    LIVE_TIER2_PROVIDER === "clef" &&
    !(
      CLOUDFLARE_ACCOUNT_ID_PATTERN.test(CLOUDFLARE_ACCOUNT_ID) &&
      CLOUDFLARE_AUTH_TOKEN.trim()
    )
  ) {
    throw new Error(
      "Live Clef Tier 2 requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AUTH_TOKEN"
    );
  }
}
