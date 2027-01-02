import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  GEMINI_TIER4_MODEL,
  GENERALCOMPUTE_BASE_URL,
  GENERALCOMPUTE_TIER2_TIMEOUT_MS,
  LIVE_PIPELINE_CONCURRENCY,
  LIVE_TIER2_PROVIDER,
  MERGE_GROUPING_MS,
  MERGE_PUBLISH_GAP_MS,
  PIPELINE_TRACE_PRETTY_JSON,
  TIER2_REASONING_EFFORT,
} from "./env";

describe("meeting-mode env defaults", () => {
  test("live analysis has bounded overlap", () => {
    expect(LIVE_PIPELINE_CONCURRENCY).toBe(2);
    expect(LIVE_TIER2_PROVIDER).toBe("generalcompute");
  });
  test("merger publish gap stays short (P2.3)", () => {
    expect(process.env.MERGE_PUBLISH_GAP_MS).toBeUndefined();
    expect(MERGE_PUBLISH_GAP_MS).toBe(250);
    expect(MERGE_GROUPING_MS).toBe(5000);
  });

  test("Tier 2 timeout caps FIFO head-of-line blocking (P2.7)", () => {
    expect(process.env.GENERALCOMPUTE_TIER2_TIMEOUT_MS).toBeUndefined();
    expect(GENERALCOMPUTE_TIER2_TIMEOUT_MS).toBe(3000);
  });

  test("pretty pipeline traces default off (P2.14)", () => {
    expect(process.env.PIPELINE_TRACE_PRETTY_JSON).toBeUndefined();
    expect(PIPELINE_TRACE_PRETTY_JSON).toBe(false);
  });

  test("Tier 2 provider URL defaults to General Compute", () => {
    expect(process.env.GENERALCOMPUTE_BASE_URL).toBeUndefined();
    expect(GENERALCOMPUTE_BASE_URL).toBe("https://api.generalcompute.com/v1");
  });

  test("Tier 2 reasoning effort defaults to low", () => {
    expect(process.env.TIER2_REASONING_EFFORT).toBeUndefined();
    expect(TIER2_REASONING_EFFORT).toBe("low");
  });

  test("Tier 4 defaults to gemini-3.5-flash-lite", () => {
    expect(process.env.GEMINI_TIER4_MODEL).toBeUndefined();
    expect(GEMINI_TIER4_MODEL).toBe("gemini-3.5-flash-lite");
  });
});

describe("live Tier 2 provider configuration", () => {
  function validateProvider(
    provider: string,
    overrides: Record<string, string> = {}
  ) {
    return spawnSync(
      process.execPath,
      [
        "--no-env-file",
        "-e",
        "import { validateEnv } from './env.ts'; validateEnv()",
      ],
      {
        cwd: import.meta.dir,
        env: {
          ...process.env,
          NODE_ENV: "production",
          LIVE_AI_PROVIDER: "",
          LIVE_TIER2_PROVIDER: provider,
          GEMINI_API_KEY: "fixture",
          GENERALCOMPUTE_API_KEY: "",
          CLOUDFLARE_ACCOUNT_ID: "",
          CLOUDFLARE_AUTH_TOKEN: "",
          ...overrides,
        },
      }
    );
  }

  test("production rejects shadow mode because it suppresses live delivery", () => {
    expect(
      validateProvider("gemini", {
        LIVE_ALERT_MODE: "shadow",
      }).stderr.toString()
    ).toContain("shadow");
  });

  test("Gemini rollback needs neither Cloudflare nor General Compute", () => {
    expect(validateProvider("gemini").status).toBe(0);
  });

  test("Clef requires Cloudflare credentials but works without General Compute", () => {
    expect(validateProvider("clef").stderr.toString()).toContain(
      "Live Clef Tier 2 requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AUTH_TOKEN"
    );
    expect(
      validateProvider("clef", {
        CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
        CLOUDFLARE_AUTH_TOKEN: "fixture",
      }).status
    ).toBe(0);
  });

  test("the General Compute key is still required where that provider runs", () => {
    expect(validateProvider("generalcompute").stderr.toString()).toContain(
      "GENERALCOMPUTE_API_KEY is required"
    );
  });

  test("Ember selects both live calls and rejects conflicting extraction providers", () => {
    const meta = { LIVE_AI_PROVIDER: "meta", META_API_KEY: "fixture" };
    expect(validateProvider("", meta).status).toBe(0);
    expect(validateProvider("clef", meta).stderr.toString()).toContain(
      "Unset LIVE_TIER2_PROVIDER"
    );
    expect(
      validateProvider("", { ...meta, META_API_KEY: "" }).stderr.toString()
    ).toContain("META_API_KEY is required");
  });

  test("rejects unknown live providers", () => {
    expect(validateProvider("typo").stderr.toString()).toContain(
      "LIVE_TIER2_PROVIDER must be generalcompute, gemini, or clef"
    );
  });
});
