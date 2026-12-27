import { createMeetingModeLogger } from "../../logger";
import type { Utterance } from "../../transcript/utterances/types";
import { incrementCounter, recordHistogram } from "../metrics";
import { explicitRevision } from "./claim-index";
import { claimSpans } from "./claims";
import { MAX_LIVE_RISKS } from "./risk-batch";

const log = createMeetingModeLogger("alert-recovery");
const MAX_PENDING = 128;
export const LAST_ATTEMPT = 3;

export interface DeferredTurn {
  attempt: number;
  utterance: Utterance;
}

function adjacent(previous: Utterance, current: Utterance) {
  const a = previous.speaker;
  const b = current.speaker;
  const gap = current.timestamp - previous.timestamp - previous.duration * 1000;
  return (
    previous.sessionId === current.sessionId &&
    previous.channel !== undefined &&
    previous.channel === current.channel &&
    previous.topicId === current.topicId &&
    a.confidence > 0 &&
    b.confidence > 0 &&
    a.type === b.type &&
    !!a.speakerId &&
    a.speakerId === b.speakerId &&
    a.userId === b.userId &&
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
    if (!adjacent(last, next)) {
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
  delayMs?: number;
  exhaust: (item: DeferredTurn) => Promise<void>;
  process: (batch: RecoveryBatch) => Promise<DeferredTurn[]>;
  refill?: () => Promise<DeferredTurn[]>;
  sessionId: string;
}

// One independently paced recovery request per session. Overflow stays
// pending on the canonical turn and is paged back at the low-water mark.
export class LiveRecovery {
  private readonly options: RecoveryOptions;
  private readonly pending = new Map<string, DeferredTurn>();
  private readonly running = new Set<string>();
  private readonly waiters = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private active = false;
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
      utterance: { ...turn, speaker: { ...turn.speaker } },
      attempt,
    });
    this.schedule();
  }

  private schedule() {
    if (this.closed || this.active || this.timer || this.holds) {
      return;
    }
    if (!(this.pending.size || this.overflow)) {
      this.notify();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!(this.holds || this.closed)) {
        this.active = true;
        this.processNext()
          .catch((error) => {
            incrementCounter("pipeline.recovery_storage_errors_total");
            log.warn({ err: error }, "Recovery checkpoint unavailable");
          })
          .finally(() => {
            this.active = false;
            this.running.clear();
            this.schedule();
          });
      }
    }, this.options.delayMs ?? 200);
  }

  private async processNext() {
    if (this.overflow && this.pending.size <= MAX_PENDING / 2) {
      this.overflow = false;
      const next = await this.options.refill?.();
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
    const group = buildRecoveryBatch(items);
    for (const { utterance } of group.turns) {
      this.pending.delete(utterance.utteranceId);
      this.running.add(utterance.utteranceId);
    }
    recordHistogram("pipeline.recovery_batch_turns", group.turns.length);
    const failed = await this.options.process(group).catch((error) => {
      log.warn({ err: error }, "Deferred analysis failed");
      return group.turns;
    });
    if (this.closed) {
      return;
    }
    for (const item of failed) {
      const attempt = item.attempt + 1;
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
    this.pending.clear();
    this.notify();
  }
}
