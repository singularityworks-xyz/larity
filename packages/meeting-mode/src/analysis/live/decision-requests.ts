import { incrementCounter } from "../metrics";

const retryable = new Set([429, 500, 502, 503, 504]);
export const minimumAttemptMs = 1000;

function cooldown(headers: Headers | undefined) {
  const raw = headers?.get("retry-after");
  const milliseconds = Number(headers?.get("retry-after-ms"));
  let delay = 0;
  if (raw) {
    const seconds = Number(raw);
    delay = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(raw) - Date.now();
  }
  return Math.max(
    0,
    Number.isFinite(delay) ? delay : 0,
    Number.isFinite(milliseconds) ? milliseconds : 0
  );
}

function refusal(error: unknown) {
  if (
    !(
      error instanceof Error &&
      "status" in error &&
      typeof error.status === "number" &&
      retryable.has(error.status)
    )
  ) {
    return;
  }
  const headers =
    "headers" in error && error.headers instanceof Headers
      ? error.headers
      : undefined;
  const quota = "code" in error && error.code === "insufficient_quota";
  return {
    pause: cooldown(headers),
    retry: !quota && headers?.get("x-should-retry") !== "false",
    backoff: error.status === 429 ? 300 : 100,
  };
}

export function waitForDecisionDelay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.ceil(ms));
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// One shared provider client per analyzer. Honor a server-requested pause
// across sessions and recovery calls without holding a live slot indefinitely.
export class DecisionRequests {
  private resumeAt = 0;

  cooldownMs() {
    return Math.max(0, this.resumeAt - performance.now());
  }

  private async waitForOpening(signal: AbortSignal, latest: number) {
    signal.throwIfAborted();
    const room = latest - this.resumeAt;
    if (room <= 0) {
      return;
    }
    const resume = this.resumeAt + Math.random() * Math.min(100, room);
    incrementCounter("pipeline.decision_cooldown_wait_total");
    await waitForDecisionDelay(resume - performance.now(), signal);
    signal.throwIfAborted();
    if (performance.now() > latest) {
      incrementCounter("pipeline.decision_cooldown_expired_total");
      throw new Error("Decision cooldown budget expired");
    }
  }

  async run<T>(
    invoke: () => Promise<T>,
    signal: AbortSignal,
    deadline: number,
    urgent: boolean,
    cooldownWaitUntil?: number
  ) {
    // A new urgent job may still have queue budget when a shared pause
    // ends. Wait once, without charging a request or moving either deadline.
    if (urgent && cooldownWaitUntil !== undefined && this.cooldownMs() > 0) {
      await this.waitForOpening(
        signal,
        Math.min(cooldownWaitUntil, deadline - minimumAttemptMs)
      );
    }
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      if (performance.now() < this.resumeAt) {
        incrementCounter("pipeline.decision_cooldown_total");
        throw new Error("Decision provider cooling down");
      }
      incrementCounter("pipeline.decision_requests_total");
      if (attempt) {
        incrementCounter("pipeline.decision_retries_total");
      }
      try {
        return await invoke();
      } catch (error) {
        incrementCounter("pipeline.decision_unmetered_failures_total");
        const policy = refusal(error);
        if (!policy) {
          throw error;
        }
        const now = performance.now();
        this.resumeAt = Math.max(this.resumeAt, now + policy.pause);
        const delay =
          Math.max(policy.backoff, this.resumeAt - now) + Math.random() * 100;
        if (
          attempt ||
          !urgent ||
          !policy.retry ||
          deadline - now < delay + minimumAttemptMs
        ) {
          throw error;
        }
        await waitForDecisionDelay(delay, signal);
        if (deadline - performance.now() < minimumAttemptMs) {
          throw error;
        }
      }
    }
  }
}
