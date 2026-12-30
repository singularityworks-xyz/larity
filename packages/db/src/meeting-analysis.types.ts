import type { MeetingAnalysis } from "@larity/contracts/meeting-analysis";

// Preserve the existing import path for workers and control.
export type {
  KeyMomentCategory,
  MeetingAnalysis,
  MeetingKeyMoment,
  MeetingSpeakerStats,
} from "@larity/contracts/meeting-analysis";

export function isMeetingAnalysis(value: unknown): value is MeetingAnalysis {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    v.schemaVersion === 1 &&
    typeof v.purpose === "string" &&
    typeof v.outcome === "string" &&
    typeof v.prose === "string" &&
    typeof v.tone === "string" &&
    typeof v.clientSentiment === "string" &&
    Array.isArray(v.keyMoments) &&
    Array.isArray(v.speakers)
  );
}
