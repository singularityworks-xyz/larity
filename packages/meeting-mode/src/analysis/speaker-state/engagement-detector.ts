import type { EngagementLevel, SpeakerState, SpeakerStateAlert } from "./types";
import { DEFAULT_SPEAKER_STATE_CONFIG } from "./types";

export interface EngagementResult {
  alert: SpeakerStateAlert | null;
  level: EngagementLevel;
}

export function detectDisengagement(
  state: SpeakerState,
  config = DEFAULT_SPEAKER_STATE_CONFIG
): EngagementResult {
  const { toneHistory, speaker, utteranceCount } = state;

  if (utteranceCount < config.disengagementMinResponses) {
    return { level: "active", alert: null };
  }

  if (speaker.type !== "EXTERNAL" || !(speaker.confidence > 0)) {
    return { level: "active", alert: null };
  }

  let consecutiveShort = 0;
  for (let i = toneHistory.length - 1; i >= 0; i--) {
    const entry = toneHistory[i];
    if (entry && entry.wordCount <= config.disengagementShortResponseWords) {
      consecutiveShort++;
    } else {
      break;
    }
  }

  if (consecutiveShort >= config.disengagementConsecutiveShort) {
    const alert: SpeakerStateAlert = {
      category: "client_disengagement",
      severity: "high",
      message: `${speaker.name} appears disengaged — only brief responses recently.`,
      surfaceReason: `Last ${consecutiveShort} responses were ${config.disengagementShortResponseWords} words or fewer.`,
      suggestion:
        "Pause the current topic and ask an open-ended question to re-engage them.",
      speakerId: speaker.speakerId,
      confidence: 0.85,
    };
    return { level: "disengaged", alert };
  }

  // Split the retained history into equal time windows. Someone who
  // yields the floor and then gives a full answer is still participating.
  const start = toneHistory[0]?.timestamp ?? state.lastSpoke;
  const duration = state.lastSpoke - start;
  if (duration < 120_000 || consecutiveShort < 2) {
    return { level: "active", alert: null };
  }
  const earlier = toneHistory.filter((t) => t.timestamp < start + duration / 2);
  const later = toneHistory.length - earlier.length;
  const wasSubstantive = earlier.some(
    (t) => t.wordCount > config.disengagementShortResponseWords
  );
  if (
    wasSubstantive &&
    later >= 2 &&
    later / earlier.length < 1 - config.disengagementFrequencyDropRatio
  ) {
    const firstHalfFreq = (earlier.length * 120_000) / duration;
    const secondHalfFreq = (later * 120_000) / duration;
    const alert: SpeakerStateAlert = {
      category: "client_disengagement",
      severity: "medium",
      message: `${speaker.name}'s participation has dropped significantly.`,
      surfaceReason: `Response frequency fell from ${firstHalfFreq.toFixed(1)}/min to ${secondHalfFreq.toFixed(1)}/min.`,
      suggestion:
        "Check in with them directly — they may have concerns they haven't voiced.",
      speakerId: speaker.speakerId,
      confidence: 0.75,
    };
    return { level: "passive", alert };
  }

  return { level: "active", alert: null };
}
