import { GoogleGenAI } from "@google/genai";
import { incrementCounter } from "../analysis/metrics";
import { GEMINI_API_KEY } from "../env";
import { createMeetingModeLogger } from "../logger";

const log = createMeetingModeLogger("topic-embedder");
const embeddingTimeoutMs = 1500;
const retryFallbackMs = 60_000;
const duration = /^(\d+(?:\.\d+)?)s$/u;

function retryDelayMs(message: string) {
  try {
    const details: unknown = JSON.parse(message)?.error?.details;
    if (Array.isArray(details)) {
      for (const detail of details) {
        if (detail?.["@type"] !== "type.googleapis.com/google.rpc.RetryInfo") {
          continue;
        }
        const seconds = Number(duration.exec(detail.retryDelay)?.[1]);
        if (Number.isFinite(seconds) && seconds > 0 && seconds <= 86_400) {
          return Math.ceil(seconds * 1000);
        }
      }
    }
  } catch {
    // SDK errors can also contain plain text.
  }
  return retryFallbackMs;
}

// Both callers use the same project and embedding model. A refusal must
// pause both without blocking transcript publication or saving speech.
export class EmbeddingQuota {
  private until = 0;
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  paused() {
    return this.now() < this.until;
  }
  pause(message: string) {
    this.until = Math.max(this.until, this.now() + retryDelayMs(message));
  }
}

const projectQuota = new EmbeddingQuota();
type Embed = (text: string, signal: AbortSignal) => Promise<number[]>;
function googleEmbedding(): Embed {
  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
  return async (text, signal) => {
    const response = await ai.models.embedContent({
      model: "gemini-embedding-2-preview",
      contents: text,
      config: { outputDimensionality: 768, abortSignal: signal },
    });
    return response.embeddings?.[0]?.values ?? [];
  };
}

export class GoogleGenAIEmbedder {
  private readonly request: Embed;
  private readonly quota: EmbeddingQuota;
  constructor(request = googleEmbedding(), quota = projectQuota) {
    this.request = request;
    this.quota = quota;
  }
  async embed(text: string, timeoutMs = embeddingTimeoutMs): Promise<number[]> {
    if (this.quota.paused()) {
      incrementCounter("pipeline.embedding_cooldown_total");
      throw new Error("Embedding temporarily paused");
    }
    incrementCounter("pipeline.embedding_requests_total");
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const values = await Promise.race([
        this.request(text, controller.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("Embedding deadline"));
            controller.abort();
          }, timeoutMs);
        }),
      ]);
      if (!values.length) {
        throw new Error("Empty embedding");
      }
      return values;
    } catch (error) {
      incrementCounter("pipeline.embedding_errors_total");
      if (error instanceof Error && "status" in error && error.status === 429) {
        this.quota.pause(error.message);
        incrementCounter("pipeline.embedding_rate_limits_total");
        log.warn("Embedding request rate limited");
        throw new Error("Embedding rate limited");
      }
      // Provider errors can echo the transcript or request details.
      if (controller.signal.aborted) {
        throw new Error(`Embedding timed out after ${timeoutMs}ms`);
      }
      throw new Error("Embedding unavailable");
    } finally {
      clearTimeout(timer);
    }
  }
}
