// An isolated speech replay owns one meeting for the lifetime of its
// process. No signal from a client may select a decision contract.
export interface ReplayProfile {
  readonly commercialCues: boolean;
  readonly dualUrgent: boolean;
  readonly evidence: boolean;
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
