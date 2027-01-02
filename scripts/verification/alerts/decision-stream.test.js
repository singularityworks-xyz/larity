import { expect, test } from "bun:test";
import { collectStream } from "./decision-stream";

function chunk(content, finish_reason = null) {
  return { choices: [{ index: 0, delta: { content }, finish_reason }] };
}
const usage = {
  choices: [],
  usage: { prompt_tokens: 8, completion_tokens: 12 },
};
test("record transport and content separately, wait for stop and usage, never retain streamed text in timings", async () => {
  const parts = [
    chunk(null),
    chunk('{"risks":'),
    chunk("[]}"),
    chunk(null, "stop"),
    usage,
  ];
  let ms = 10;
  const answer = await collectStream(parts, () => ++ms);
  expect(answer).toEqual({
    text: '{"risks":[]}',
    promptTokens: 8,
    completionTokens: 12,
    stream: {
      firstChunkMs: 11,
      firstContentMs: 12,
      lastContentMs: 13,
      stopMs: 14,
      doneMs: 16,
      parts: 2,
    },
  });
});
test("an interrupted, truncated, refused or mixed response cannot release even a complete-looking object", async () => {
  const full = chunk('{"risks":[]}');
  const stop = chunk(null, "stop");
  for (const messages of [
    [full],
    [full, chunk(null, "length")],
    [full, stop, full],
    [full, stop, stop],
    [full, { choices: [{ index: 1, delta: {}, finish_reason: "stop" }] }],
    [
      full,
      {
        choices: [
          { index: 0, delta: { refusal: "no" }, finish_reason: "stop" },
        ],
      },
    ],
    [stop, usage],
  ]) {
    await expect(collectStream(messages, () => 1)).rejects.toThrow();
  }
  const unmetered = await collectStream([full, stop], () => 1);
  expect(unmetered.completionTokens).toBe(0);
});

test("report separates content delay from completion and rejects mixed or invalid stream timings", async () => {
  const { summarize } = await import("./commercial-decision-report");
  const { frozenCases, order } = await import("./commercial-decisions");
  const rows = order.map(({ compact, ...trial }) => ({
    ...trial,
    streamed: compact,
    revision: "b".repeat(40),
    model: "muse-ember-1.1",
    digest: "4".repeat(64),
    calls: 1,
    completed: 1,
    ms: 100,
    providerMs: 95,
    cpuMs: 3,
    input: 100,
    output: 20,
    usd: 0.000_014,
    passed: true,
    failed: false,
    specialized: false,
    alerts: frozenCases.find((c) => c.id === trial.id).expected.length,
    stream: compact
      ? {
          headersMs: 60,
          firstChunkMs: 70,
          firstContentMs: 80,
          lastContentMs: 90,
          stopMs: 94,
          doneMs: 95,
          parts: 3,
        }
      : undefined,
  }));
  const result = summarize(rows);
  expect(result.streamed.content.required.firstContentMs.median).toBe(80);
  expect(result.streamed.content.quiet.afterContentMs.median).toBe(15);
  expect(result.streamed.content.required.count).toBe(25);
  for (const patch of [
    { stopMs: 88 },
    { headersMs: 81 },
    { firstContentMs: null },
    { doneMs: 800 },
    { parts: 0 },
    { raw: "private" },
  ]) {
    const broken = structuredClone(rows);
    Object.assign(broken[1].stream, patch);
    expect(() => summarize(broken)).toThrow();
  }
  rows[0].stream = rows[1].stream;
  expect(() => summarize(rows)).toThrow();
});
