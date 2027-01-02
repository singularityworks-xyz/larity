import { createMeetingModeLogger } from "../../logger";
import { incrementCounter } from "../metrics";
import type { AnalysisStore, SignalSource, SpeakerSignal } from "./checkpoints";
import { MAX_PENDING } from "./recovery";

const log = createMeetingModeLogger("speaker-signals");
type Save = NonNullable<AnalysisStore["saveSignal"]>;
interface Missed {
  notice: SpeakerSignal;
  source: SignalSource;
}

export async function retryOnce<T>(
  send: () => Promise<T>,
  signal?: AbortSignal
) {
  try {
    return await send();
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return await send();
  }
}

// Retain only the original owner's undelivered receipts. Retrying the
// pending write cannot publish an alert, rerun inference or change its audience.
export class SignalJournal {
  private readonly missed = new Map<string, Missed>();
  private dropped = 0;
  private reported = false;
  private flushing?: Promise<void>;
  private readonly write: Save;
  private readonly signal: AbortSignal;
  constructor(write: Save, signal: AbortSignal) {
    this.write = write;
    this.signal = signal;
  }

  async save(
    { sessionId, utteranceId }: SignalSource,
    id: string,
    notice: SpeakerSignal
  ) {
    if (this.signal.aborted) {
      return false;
    }
    const source = { sessionId, utteranceId };
    try {
      return await retryOnce(() => this.write(source, id, notice), this.signal);
    } catch (error) {
      // A failed acknowledgement already has a durable pending record.
      if (!(notice.delivered || this.signal.aborted)) {
        if (this.missed.size >= MAX_PENDING) {
          this.dropped++;
        } else {
          this.missed.set(id, { source, notice });
        }
      }
      throw error;
    }
  }

  flush() {
    if (!this.missed.size || this.signal.aborted) {
      return;
    }
    this.flushing ??= this.retryMissed().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async retryMissed() {
    for (const [id, { source, notice }] of this.missed) {
      if (this.signal.aborted) {
        return;
      }
      try {
        if (!(await this.write(source, id, notice))) {
          incrementCounter("pipeline.speaker_signal_fenced_total");
          this.dropped++;
        }
        this.missed.delete(id);
      } catch {
        // Keep the queue for the next idle/drain. Do not hammer an unavailable store.
        return;
      }
    }
  }

  report() {
    const unrecorded = this.missed.size + this.dropped;
    if (unrecorded && !this.reported) {
      this.reported = true;
      incrementCounter("pipeline.speaker_signal_unrecorded_total", unrecorded);
      log.error({ unrecorded }, "Speaker signal receipts missing at close");
    }
  }
}
