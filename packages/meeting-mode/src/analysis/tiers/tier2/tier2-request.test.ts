import { describe, expect, test } from "bun:test";
import { spawnSync } from "bun";
import type { Tier2Input } from "../../types";
import { buildTier2Request } from "./tier2";

function makeInput(): Tier2Input {
  return {
    utterance: "we will deliver by friday",
    speaker: {
      confidence: 1,
      diarizationIndices: [1001],
      isCurrentUser: false,
      name: "Rahul",
      speakerId: "spk_1001",
      type: "TEAM",
    },
    recentSameSpeaker: [],
    topicLabel: undefined,
    knownClientMembers: [],
  };
}

describe("Tier 2 request contract", () => {
  test("targets General Compute gpt-oss-120b with reasoning low", () => {
    const request = buildTier2Request(makeInput());
    expect(request.model).toBe("gpt-oss-120b");
    expect(request.reasoning_effort).toBe("low");
    expect(request.temperature).toBe(0);
    expect("reconnectAttempts" in request).toBe(false);
  });

  test("uses strict json_schema with a system + user turn", () => {
    const request = buildTier2Request(makeInput());
    const format = request.response_format as {
      type: string;
      json_schema: { name: string; strict: boolean; schema: unknown };
    };
    expect(format.type).toBe("json_schema");
    expect(format.json_schema.strict).toBe(true);
    expect(format.json_schema.name).toBe("Tier2Classification");
    expect(format.json_schema.schema).toBeDefined();

    const messages = request.messages as Array<{
      role: string;
      content: string;
    }>;
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe("system");
    expect(messages[1]?.role).toBe("user");
    expect(messages[1]?.content).toContain("we will deliver by friday");
  });
});

test("Ember uses minimal effort even with a General Compute override", () => {
  const result = spawnSync(
    [
      process.execPath,
      "-e",
      `
    import {buildTier2Request} from "./tier2";
    const {model,reasoning_effort}=buildTier2Request(${JSON.stringify(makeInput())});
    console.log(JSON.stringify({model,reasoning_effort}));
  `,
    ],
    {
      cwd: import.meta.dir,
      env: {
        ...process.env,
        LIVE_AI_PROVIDER: "meta",
        TIER2_REASONING_EFFORT: "high",
      },
    }
  );
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual({
    model: "muse-ember-1.1",
    reasoning_effort: "minimal",
  });
});
