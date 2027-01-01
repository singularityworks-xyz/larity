import { expect, test } from "bun:test";
import { analysis, deferred, fixture, utterance } from "./engine-live.fixture";
import {
  buildPipelineTracePayload,
  type PipelineTracePayload,
  stringifyPipelineTracePayload,
} from "./pipeline-trace";

test("a queued decision reports queue and delivery time independently from model token counts", async () => {
  const { engine } = fixture({
    analyze: () =>
      Promise.resolve({
        ...analysis(),
        timing: { requestMs: 200, validationMs: 2 },
      }),
  });
  const done = deferred<PipelineTracePayload>();
  engine.evaluateUtteranceQueued(utterance(0), (turn, result) => {
    done.resolve(buildPipelineTracePayload(turn, result));
    return Promise.resolve();
  });
  const data = await done.promise;
  expect(data.tier4?.surfaced).toBe(true);
  expect(data.latencyMs?.queue).toBeGreaterThanOrEqual(0);
  expect(data.latencyMs?.delivery).toBeGreaterThanOrEqual(0);
  expect(data.latencyMs).toMatchObject({ decisionRequest: 200, validation: 2 });
  expect(data.tier4?.tokens).toEqual({ input: 100, output: 50 });
  engine.closeAll();
});

test("default traces exclude speech and private alert content for both processed and dropped turns", async () => {
  const { engine } = fixture({ analyze: () => Promise.resolve(analysis()) });
  const turn = utterance(0);
  const result = await engine.evaluateUtterance(turn);
  expect(result.tier4Outcome?.surfaced).toBe(true);
  for (const dropped of [true, false]) {
    const payload = buildPipelineTracePayload(turn, { ...result, dropped });
    const wire = stringifyPipelineTracePayload(payload);
    expect(wire).not.toContain(turn.text);
    expect(wire).not.toContain("Delivery date changed");
    expect(wire).not.toContain("previously promised");
    expect(wire).not.toContain("revised deadline");
  }
  engine.closeAll();
});

test("a grouped live abstention reports only bounded handoff diagnostics", async () => {
  const followUpTrace = {
    gate: "handoff",
    intervening: 1,
    result: "no_nomination",
  } as const;
  const { engine } = fixture({
    grouped: true,
    analyze: () =>
      Promise.resolve({
        ...analysis(),
        response: null,
        responses: [],
        followUpTrace,
      }),
  });
  const turn = utterance(0, "Back to you, private speaker.");
  const result = await engine.evaluateUtterance(turn);
  const payload = buildPipelineTracePayload(turn, result);
  expect(payload.tier4?.followUpTrace).toEqual(followUpTrace);
  expect(payload.tier4?.surfaced).toBe(false);
  expect(stringifyPipelineTracePayload(payload)).not.toContain(turn.text);
  engine.closeAll();
});

test("a grouped classifier fallback retains metering and never hides a surfaced decision", async () => {
  for (const mode of ["invalid_response", "provider_error", "ok"] as const) {
    const { engine } = fixture(
      {
        grouped: true,
        requiresClassification: true,
        analyze: () => Promise.resolve({ ...analysis(), classification: null }),
      },
      {
        enrichment: () =>
          mode === "provider_error"
            ? Promise.reject(new Error("private-classifier-error"))
            : Promise.resolve({
                text:
                  mode === "ok"
                    ? JSON.stringify(analysis().classification)
                    : "private-invalid-json",
                promptTokens: 71,
                completionTokens: 8,
              }),
      }
    );
    const turn = utterance(0);
    const result = await engine.evaluateUtterance(turn);
    const payload = buildPipelineTracePayload(turn, result);
    expect(payload.tier4?.surfaced).toBe(true);
    expect(payload.tier2?.classifier?.status).toBe(mode);
    expect(payload.tier2?.classifier?.tokens).toEqual(
      mode === "provider_error" ? null : { input: 71, output: 8 }
    );
    expect(payload.tier2?.classifier?.queueMs).toBeGreaterThanOrEqual(0);
    expect(stringifyPipelineTracePayload(payload)).not.toContain("private-");
    engine.closeAll();
  }
});

test("a billed empty response records its zero output and nonzero input", async () => {
  const { engine } = fixture(
    {
      grouped: true,
      requiresClassification: true,
      analyze: () => Promise.resolve({ ...analysis(), classification: null }),
    },
    {
      enrichment: () =>
        Promise.resolve({ text: "", promptTokens: 71, completionTokens: 0 }),
    }
  );
  try {
    const turn = utterance(0);
    const payload = buildPipelineTracePayload(
      turn,
      await engine.evaluateUtterance(turn)
    );
    expect(payload.tier2?.classifier).toMatchObject({
      status: "invalid_response",
      tokens: { input: 71, output: 0 },
    });
  } finally {
    engine.closeAll();
  }
});
