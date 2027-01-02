import { attributable } from "./identity";
import type { SpeakerState, SpeakerStateAlert, ToneTrajectory } from "./types";
import { DEFAULT_SPEAKER_STATE_CONFIG, TONE_NUMERIC_SCALE } from "./types";

export interface ToneAnalysisResult {
  alert: SpeakerStateAlert | null;
  trajectory: ToneTrajectory;
}

export function analyzeToneTrajectory(
  state: SpeakerState,
  config = DEFAULT_SPEAKER_STATE_CONFIG
): ToneAnalysisResult {
  const { toneHistory, speaker } = state;

  if (
    !(
      attributable(speaker) &&
      toneHistory.at(-1)?.classified &&
      toneHistory.at(-2)?.classified
    )
  ) {
    return { trajectory: "stable", alert: null };
  }

  const cutoff = state.lastSpoke - config.toneShiftWindowMs;
  const recent = toneHistory.filter(
    (entry) => entry.classified && entry.timestamp >= cutoff
  );

  if (recent.length < 3) {
    return { trajectory: "stable", alert: null };
  }

  const scores = recent.map((entry) => TONE_NUMERIC_SCALE[entry.tone] ?? 0);

  const first = scores[0] as number;
  const last = scores.at(-1) as number;
  const delta = last - first;

  let trajectory: ToneTrajectory = "stable";
  if (delta > config.toneShiftThreshold && (scores.at(-2) ?? 0) > first) {
    trajectory = "escalating";
  } else if (delta < -config.toneShiftThreshold) {
    trajectory = "de-escalating";
  }

  if (trajectory !== "escalating" || speaker.type !== "TEAM") {
    return { trajectory, alert: null };
  }

  const alert: SpeakerStateAlert = {
    category: "tone_warning",
    severity: "low",
    message: "Pause and check your tone",
    surfaceReason:
      "Your last two responses may sound more forceful than your earlier remarks.",
    suggestion: "Try restating the concern in neutral, specific terms.",
    speakerId: speaker.speakerId,
    confidence: Math.min(0.95, 0.7 + Math.abs(delta) * 0.05),
  };

  return { trajectory, alert };
}
