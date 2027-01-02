import { alertDeployment } from "@larity/db/alert-deployment";

// An isolated speech replay owns one meeting for the lifetime of its
// process. No signal from a client may select a decision contract.
type ReplayMark =
  | {
      stage: "merger_release";
      uid: string;
      scheduledMs: number;
      silenceCredit?: true;
      timerMs: number;
      queueMs: number;
    }
  | {
      stage: "confirmed" | "flush";
      ch: number;
      endSample: number;
      cueFlush?: true;
    }
  | { stage: "start" | "finish"; uid: string; revision?: number };
export interface ReplayProfile {
  readonly commercialCues: boolean;
  readonly dualUrgent: boolean;
  readonly evidence: boolean;
  readonly holdAmount?: boolean;
  readonly mark?: (point: ReplayMark) => void;
  readonly paired: boolean;
}
let pinned: { sessionId: string; profile: ReplayProfile } | undefined;

export function pinReplay(sessionId: string, profile: ReplayProfile) {
  if (
    process.env.NODE_ENV !== "test" ||
    process.env.LARITY_RELEASE !== "fixture" ||
    process.env.LIVE_ALERT_MODE !== "grouped" ||
    process.env.DEEPGRAM_STREAM_LANGUAGE !== "en"
  ) {
    throw new Error(
      "Replay options require an isolated grouped English fixture"
    );
  }
  if (!sessionId || pinned) {
    throw new Error("Expected a single replay meeting");
  }
  if (profile.paired && !profile.evidence) {
    throw new Error("Paired speech decisions require word evidence");
  }
  pinned = { sessionId, profile: Object.freeze({ ...profile }) };
}

export function replayFor(sessionId: string) {
  return pinned?.sessionId === sessionId ? pinned.profile : undefined;
}

// Only isolated fixtures may override server settings or attach trace hooks.
export function sessionAlertProfile(sessionId: string) {
  return replayFor(sessionId) ?? alertDeployment.profile;
}

// Capture the revision before asynchronous analysis can overlap a correction.
export function beginReplayDecision(
  invoked: boolean,
  turn: { sessionId: string; utteranceId: string; revision?: number }
) {
  const mark = invoked ? replayFor(turn.sessionId)?.mark : undefined;
  if (!mark) {
    return;
  }
  const uid = turn.utteranceId;
  const revision = turn.revision;
  mark({ stage: "start", uid, revision });
  return () => mark({ stage: "finish", uid, revision });
}

// The timeout can fire before a queued sibling supersedes the pending turn.
// Emit only when the finalizer verifies ownership and releases the turn.
export function beginReplayWait(
  sessionId: string,
  uid: string,
  scheduledMs: number,
  silenceCredit = false
) {
  const mark = replayFor(sessionId)?.mark;
  if (!mark) {
    return;
  }
  const scheduled = performance.now();
  return () => {
    const fired = performance.now();
    return () =>
      mark({
        stage: "merger_release",
        uid,
        scheduledMs,
        ...(silenceCredit ? { silenceCredit: true as const } : {}),
        timerMs: Math.round(fired - scheduled),
        queueMs: Math.round(performance.now() - fired),
      });
  };
}
