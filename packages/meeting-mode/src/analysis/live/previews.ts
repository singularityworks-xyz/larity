import { repair } from "../../transcript/utterances/endpoint";
import type { Utterance } from "../../transcript/utterances/types";
import { incrementCounter } from "../metrics";
import type { LiveAnalysis } from "./live-analyzer";

interface PreviewSlot {
  busy: boolean;
  entry?: Preview;
  last: number;
}
type Stage = "partial" | "pending";
interface Preview {
  id: string;
  key: string;
  result: Promise<LiveAnalysis | null>;
  stage: Stage;
  start: number;
  timestamp: number;
}
const risk =
  /\b(?:discount|price|refund|approve|approved|approval|legal|share|publish|published|guarantee|promise|cannot|can't|won't|deadline|deliver|delivery|release|commit|contract|confidential)\b|[%$₹€£]/iu;
const terminal = /[.!?।]$/u;
const incomplete =
  /(?:[,;:]|\b(?:and|but|to|the|until|before|for|by|unless|if|because))\.?$/iu;

export function candidate(text: string, stage: Stage) {
  return (
    text.length >= 24 &&
    text.length <= 2000 &&
    risk.test(text) &&
    !repair.test(text) &&
    !incomplete.test(text) &&
    (stage === "pending" || terminal.test(text))
  );
}

export class DecisionPreviews {
  private readonly sessions = new Map<string, Map<number, PreviewSlot>>();
  start(
    turn: Utterance,
    stage: Stage,
    key: string,
    invoke: () => Promise<LiveAnalysis>
  ) {
    if (turn.channel === undefined) {
      return;
    }
    const channels =
      this.sessions.get(turn.sessionId) ?? new Map<number, PreviewSlot>();
    this.sessions.set(turn.sessionId, channels);
    const slot = channels.get(turn.channel) ?? {
      busy: false,
      last: Number.NEGATIVE_INFINITY,
    };
    channels.set(turn.channel, slot);
    const now = performance.now();
    if (
      slot.busy ||
      now - slot.last < 2500 ||
      (slot.entry?.key === key && now - slot.last < 8000)
    ) {
      return;
    }
    slot.busy = true;
    slot.last = now;
    incrementCounter(`pipeline.preview_${stage}_started`);
    const result = invoke()
      .catch(() => null)
      .finally(() => {
        slot.busy = false;
      });
    slot.entry = {
      stage,
      key,
      start: now,
      timestamp: turn.timestamp,
      id: turn.utteranceId,
      result,
    };
  }

  take(turn: Utterance, key: () => string | undefined) {
    if (turn.channel === undefined) {
      return;
    }
    const slot = this.sessions.get(turn.sessionId)?.get(turn.channel);
    const entry = slot?.entry;
    if (!(slot && entry)) {
      return;
    }
    const end = turn.timestamp + turn.duration * 1000;
    if (entry.timestamp > end) {
      return;
    }
    slot.entry = undefined;
    const matches =
      entry.stage === "partial"
        ? entry.timestamp >= turn.timestamp && entry.timestamp <= end
        : entry.id === turn.utteranceId && entry.timestamp === turn.timestamp;
    if (
      !matches ||
      key() !== entry.key ||
      performance.now() - entry.start > 8000
    ) {
      incrementCounter("pipeline.preview_rejected");
      return;
    }
    return entry.result.then((result) => {
      if (!result?.response) {
        incrementCounter("pipeline.preview_failed");
        return null;
      }
      incrementCounter(`pipeline.preview_${entry.stage}_used`);
      return { ...result, promptTokens: 0, completionTokens: 0 };
    });
  }

  clear(sessionId?: string) {
    if (sessionId === undefined) {
      this.sessions.clear();
    } else {
      this.sessions.delete(sessionId);
    }
  }
}
