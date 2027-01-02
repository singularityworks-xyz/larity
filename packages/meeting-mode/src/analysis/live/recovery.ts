import { createMeetingModeLogger } from "../../logger";
import { continuousVoice } from "../../transcript/utterances/endpoint";
import { joinSources, speechSource } from "../../transcript/utterances/source";
import type { Utterance } from "../../transcript/utterances/types";
import { incrementCounter, recordHistogram } from "../metrics";
import type { RetryClaims, ReviewProgress } from "./checkpoints";
import { explicitRevision } from "./claim-index";
import { claimSpans } from "./claims";
import { MAX_LIVE_RISKS } from "./risk-batch";

const log = createMeetingModeLogger("alert-recovery");
export const MAX_PENDING = 128;
export const LAST_ATTEMPT = 3;

export interface DeferredTurn {
  attempt: number;
  retryClaims?: RetryClaims;
  reviewProgress?: ReviewProgress;
  sourceTextChanged?: boolean;
  utterance: Utterance;
}

function adjacent(previous: Utterance, current: Utterance) {
  const a = previous.speaker;
  const gap = current.timestamp - previous.timestamp - previous.duration * 1000;
  return (
    previous.sessionId === current.sessionId &&
    previous.channel !== undefined &&
    continuousVoice(previous, current) &&
    previous.topicId === current.topicId &&
    a.confidence > 0 &&
    (a.type === "EXTERNAL" || !!a.userId) &&
    gap >= -200 &&
    gap <= 350 &&
    !explicitRevision(previous.text) &&
    !explicitRevision(current.text)
  );
}

// Keep original ids and timestamps. Concatenation is allowed only if the
// provider's clause addresses map one-to-one to the original spans.
export function buildRecoveryBatch(items: DeferredTurn[]) {
  const first = items[0];
  if (!first) {
    throw new Error("Missing deferred utterance");
  }
  const turns = [first];
  const initial = first.utterance;
  let utterance = initial;
  const map = (u: Utterance) =>
    claimSpans(u.text).map(({ index }) => ({ utterance: u, index }));
  const claims = map(initial);
  let last = initial;
  for (const item of items.slice(1, 3)) {
    const next = item.utterance;
    if (first.retryClaims || item.retryClaims || !adjacent(last, next)) {
      break;
    }
    const text = `${utterance.text.trim()}; ${next.text.trim()}`;
    const added = map(next);
    const count = claims.length + added.length;
    if (
      text.length > 768 ||
      !added.length ||
      count > MAX_LIVE_RISKS ||
      claimSpans(text).length !== count
    ) {
      break;
    }
    claims.push(...added);
    turns.push(item);
    utterance = {
      ...initial,
      [speechSource]: joinSources(utterance, next, text),
      text,
      wordCount: utterance.wordCount + next.wordCount,
      duration: (next.timestamp - initial.timestamp) / 1000 + next.duration,
    };
    last = next;
  }
  return { utterance, claims, turns };
}

export type RecoveryBatch = ReturnType<typeof buildRecoveryBatch>;
interface RecoveryOptions {
  cooldownMs?: () => number;
  delayMs?: number;
  exhaust: (item: DeferredTurn) => Promise<void>;
  offline?: (item: DeferredTurn) => boolean;
  process: (batch: RecoveryBatch) => Promise<DeferredTurn[]>;
  refill?: () => Promise<DeferredTurn[]>;
  sessionId: string;
}

// One background request normally, two under sustained pressure. Overflow stays
// pending on the canonical turn and is paged back at the low-water mark.
export class LiveRecovery {
  private readonly options: RecoveryOptions;
  private readonly pending = new Map<string, DeferredTurn>();
  private readonly running = new Set<string>();
  private readonly refreshed = new Map<string, DeferredTurn>();
  private readonly waiters = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private paused?: ReturnType<typeof setTimeout>;
  private draining = false;
  private active = 0;
  private correcting = false;
  private failures = 0;
  private closed = false;
  private holds = 0;
  private overflow = false;

  constructor(options: RecoveryOptions) {
    this.options = options;
  }

  get blocked() {
    return (
      this.holds > 0 ||
      Array.from(this.pending.values()).some((t) =>
        explicitRevision(t.utterance.text)
      )
    );
  }

  holdCorrection() {
    this.holds++;
    let held = true;
    return () => {
      if (held) {
        held = false;
        this.holds--;
        this.schedule();
      }
    };
  }

  refresh(item: DeferredTurn) {
    const id = item.utterance.utteranceId;
    if (!this.closed && this.running.has(id)) {
      this.refreshed.set(id, item);
      return;
    }
    this.defer(item);
  }

  defer(item: DeferredTurn) {
    const { utterance, attempt } = item;
    const id = utterance.utteranceId;
    if (utterance.sessionId !== this.options.sessionId) {
      throw new Error("Mismatched analysis session");
    }
    if (this.closed || this.pending.has(id) || this.running.has(id)) {
      return;
    }
    if (this.pending.size >= MAX_PENDING) {
      this.overflow = true;
      incrementCounter("pipeline.recovery_spilled_total");
      return;
    }
    const {
      embedding: _embedding,
      embeddingPromise: _promise,
      ...turn
    } = utterance;
    this.pending.set(id, {
      utterance: {
        ...turn,
        speaker: {
          ...turn.speaker,
          diarizationIndices: [...turn.speaker.diarizationIndices],
        },
      },
      attempt,
      retryClaims: item.retryClaims,
      reviewProgress: item.reviewProgress,
      sourceTextChanged: item.sourceTextChanged,
    });
    if (this.paused && this.options.offline?.(item)) {
      this.wake();
    }
    this.schedule();
  }

  private wake() {
    clearTimeout(this.paused);
    this.paused = undefined;
  }

  beginDrain() {
    this.draining = true;
    this.wake();
    this.schedule();
  }

  private hasPermit() {
    if (this.closed || this.holds || this.correcting || this.active >= 2) {
      return false;
    }
    return (
      this.active === 0 ||
      (this.pending.size >= 2 && !this.blocked && this.failures === 0)
    );
  }

  private schedule(resumed = false) {
    if (this.timer || this.paused || !this.hasPermit()) {
      return;
    }
    if (!(this.pending.size || this.overflow)) {
      if (!this.active) {
        this.notify();
      }
      return;
    }
    // Spread shared provider restarts across one normal batching window.
    const delay = this.options.delayMs ?? 200;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        if (!this.hasPermit()) {
          return;
        }
        this.active++;
        this.processNext()
          .catch((error) => {
            incrementCounter("pipeline.recovery_storage_errors_total");
            log.warn({ err: error }, "Recovery checkpoint unavailable");
          })
          .finally(() => {
            this.active--;
            this.schedule();
          });
      },
      delay * (resumed ? Math.random() : 2 ** this.failures)
    );
  }

  // Reserve only after the provider pause. A validated withdrawal needs
  // no inference and can still be delivered while other turns wait.
  private nextBatch(items: DeferredTurn[]) {
    const remaining = this.options.cooldownMs?.() ?? 0;
    if (remaining <= 0) {
      return buildRecoveryBatch(items);
    }
    const local = items.find((item) => this.options.offline?.(item));
    if (local) {
      return buildRecoveryBatch([local]);
    }
    if (this.draining) {
      // The canonical jobs remain pending or deferred for sealed review.
      incrementCounter(
        "pipeline.recovery_cooldown_handoff_total",
        this.pending.size
      );
      this.pending.clear();
      this.overflow = false;
      return;
    }
    incrementCounter("pipeline.recovery_cooldown_wait_total");
    this.wake();
    this.paused = setTimeout(
      () => {
        this.paused = undefined;
        this.schedule(true);
      },
      Math.min(60_000, Math.ceil(remaining))
    );
  }

  private async processNext() {
    if (this.overflow && this.pending.size <= MAX_PENDING / 2) {
      this.overflow = false;
      const next = await this.options.refill?.();
      this.overflow = (next?.length ?? 0) >= MAX_PENDING;
      for (const item of next ?? []) {
        this.defer(item);
      }
    }
    if (!this.pending.size || this.closed || this.holds) {
      return;
    }
    const items = [...this.pending.values()].sort(
      (a, b) =>
        Number(explicitRevision(b.utterance.text)) -
          Number(explicitRevision(a.utterance.text)) ||
        a.utterance.timestamp - b.utterance.timestamp
    );
    const group = this.nextBatch(items);
    if (!group) {
      return;
    }
    for (const { utterance } of group.turns) {
      this.pending.delete(utterance.utteranceId);
      this.running.add(utterance.utteranceId);
    }
    const correction = explicitRevision(group.utterance.text);
    if (correction) {
      this.correcting = true;
    }
    this.schedule();
    recordHistogram("pipeline.recovery_batch_turns", group.turns.length);
    try {
      const failed = await this.options.process(group).catch((error) => {
        log.warn({ err: error }, "Deferred analysis failed");
        return group.turns;
      });
      if (this.closed) {
        return;
      }
      this.failures = failed.length ? Math.min(3, this.failures + 1) : 0;
      await this.retry(failed);
    } finally {
      for (const turn of group.turns) {
        const id = turn.utterance.utteranceId;
        this.running.delete(id);
        const next = this.refreshed.get(id);
        if (next) {
          this.refreshed.delete(id);
          this.defer(next);
        }
      }
      if (correction) {
        this.correcting = false;
      }
    }
  }

  private async retry(failed: DeferredTurn[]) {
    for (const item of failed) {
      const attempt = item.attempt + 1;
      if (this.refreshed.has(item.utterance.utteranceId)) {
        continue;
      }
      this.running.delete(item.utterance.utteranceId);
      if (attempt >= LAST_ATTEMPT) {
        await this.options.exhaust({ ...item, attempt });
      } else {
        this.defer({ ...item, attempt });
      }
    }
  }

  idle(): Promise<void> {
    return this.closed ||
      !(
        this.pending.size ||
        this.holds ||
        this.active ||
        this.timer ||
        this.overflow
      )
      ? Promise.resolve()
      : new Promise((resolve) => this.waiters.add(resolve));
  }
  private notify() {
    for (const resolve of this.waiters) {
      resolve();
    }
    this.waiters.clear();
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.wake();
    this.pending.clear();
    this.refreshed.clear();
    this.notify();
  }
}
