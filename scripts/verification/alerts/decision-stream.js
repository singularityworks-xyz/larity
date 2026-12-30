// Diagnostic only. Await the complete response before handing JSON to the
// existing decision validator. No partial candidate can be published.
import assert from "node:assert/strict";
import OpenAI from "openai";
import { emberRequest } from "../../../packages/meeting-mode/src/analysis/live/decision-provider";
import {
  META_API_KEY,
  META_BASE_URL,
} from "../../../packages/meeting-mode/src/env";

export async function collectStream(chunks, elapsed) {
  const stream = { parts: 0 };
  let text = "";
  let usage;
  for await (const chunk of chunks) {
    const at = elapsed();
    stream.firstChunkMs ??= at;
    if (chunk.usage) {
      usage = chunk.usage;
    }
    if (!chunk.choices.length) {
      continue;
    }
    const [choice] = chunk.choices;
    assert(
      chunk.choices.length === 1 &&
        choice.index === 0 &&
        stream.stopMs === undefined
    );
    const { delta, finish_reason: finish } = choice;
    assert(!(delta.refusal || delta.tool_calls || delta.function_call));
    if (delta.content) {
      assert.equal(typeof delta.content, "string");
      stream.firstContentMs ??= at;
      stream.lastContentMs = at;
      stream.parts++;
      text += delta.content;
    }
    if (finish != null) {
      assert.equal(finish, "stop");
      stream.stopMs = at;
    }
  }
  assert(stream.stopMs !== undefined && text);
  stream.doneMs = elapsed();
  return {
    text,
    promptTokens: usage?.prompt_tokens ?? 0,
    completionTokens: usage?.completion_tokens ?? 0,
    stream,
  };
}

export function streamDecision() {
  const client = new OpenAI({
    apiKey: META_API_KEY,
    baseURL: META_BASE_URL,
    maxRetries: 0,
  });
  return async (prompt, signal, revision, clarity, handoff) => {
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const chunks = await client.chat.completions.create(
      {
        ...emberRequest(prompt, true, true, revision, clarity, handoff),
        stream: true,
        stream_options: { include_usage: true },
      },
      { signal }
    );
    const headersMs = elapsed();
    const result = await collectStream(chunks, elapsed);
    result.stream.headersMs = headersMs;
    return result;
  };
}
