import { type SpeakerIdentity, speakerLabel } from "@larity/contracts/speakers";
import type { speechSource, TurnSource } from "./source";

export type { SpeakerIdentity, SpeakerType } from "@larity/contracts/speakers";

export interface Utterance {
  channel?: number;
  confidenceScore: number;
  duration: number;
  embedding?: number[];
  embeddingPromise?: Promise<number[] | undefined>;
  mergedCount: number;
  revision?: number;
  sessionId: string;
  speaker: SpeakerIdentity;
  startOffset: number;
  text: string;
  timestamp: number;
  topicId?: string;
  utteranceId: string;
  wordCount: number;
  [speechSource]?: TurnSource;
}

export function createUnidentifiedSpeaker(
  diarizationIndex: number
): SpeakerIdentity {
  return {
    speakerId: `spk_${diarizationIndex}`,
    type: "EXTERNAL",
    name: speakerLabel(diarizationIndex),
    diarizationIndices: [diarizationIndex],
    isCurrentUser: false,
    confidence: 0,
  };
}

export function createDisputedSpeaker(index: number): SpeakerIdentity {
  return {
    ...createUnidentifiedSpeaker(index),
    name: "Unknown speaker",
    nameDisputed: true,
  };
}
