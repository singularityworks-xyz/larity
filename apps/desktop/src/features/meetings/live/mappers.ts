import {
  type SpeakerIdentity as BackendSpeaker,
  introduction,
  remoteIndex,
  speakerLabel,
  unconfirmedRemoteIndex,
} from "@larity/contracts/speakers";
import type {
  CommitmentStatus,
  LiveCommitment,
  LiveParticipant,
  LiveTopic,
  LiveUtterance,
  SpeakerSide,
} from "./types";

interface BackendUtterance {
  confidenceScore: number;
  duration: number;
  embedding?: number[];
  mergedCount: number;
  sessionId: string;
  speaker: BackendSpeaker;
  startOffset: number;
  text: string;
  timestamp: number;
  topicId?: string;
  utteranceId: string;
  wordCount: number;
}

interface BackendTopicState {
  centroid: number[];
  commitmentsMentioned?: unknown[];
  completeness?: Record<string, unknown>;
  constraintsMentioned?: unknown[];
  label: string;
  lastUpdated: number;
  riskFlags?: unknown[];
  summary: string;
  topicId: string;
  utteranceCount: number;
}

export interface BackendUtteranceTopicDelta {
  topicId: string;
  type: "utterance_topic";
  utteranceId: string;
}

export function isUtteranceTopicDelta(
  data: unknown
): data is BackendUtteranceTopicDelta {
  if (data === null || typeof data !== "object") {
    return false;
  }
  const record = data as Record<string, unknown>;
  return (
    record.type === "utterance_topic" &&
    typeof record.utteranceId === "string" &&
    typeof record.topicId === "string"
  );
}

interface BackendCommitment {
  contradicts?: string;
  extractedData?: Record<string, unknown>;
  id: string;
  normalizedStatement?: string;
  relatedCommitments?: string[];
  speaker: BackendSpeaker;
  statement: string;
  status: "tentative" | "confirmed" | "contradicted" | "superseded";
  supersedes?: string;
  timestamp: number;
  topicId: string;
  type: string;
  utteranceId: string;
}

interface BackendCommitmentLedgerEvent {
  commitment: BackendCommitment;
  sessionId: string;
  timestamp: number;
  type: "insert" | "status_change";
}

const BACKEND_STATUS_TO_FRONTEND: Record<string, CommitmentStatus> = {
  tentative: "TENTATIVE",
  confirmed: "CONFIRMED",
  contradicted: "CONTRADICTED",
  superseded: "SUPERSEDED",
};

function mapSpeakerTypeToSide(
  type: "TEAM" | "EXTERNAL",
  isCurrentUser: boolean
): SpeakerSide {
  if (isCurrentUser && type === "TEAM") {
    return "team_self";
  }
  if (type === "TEAM") {
    return "team";
  }
  if (type === "EXTERNAL") {
    return "external";
  }
  return "unknown";
}

const numbered = /^Speaker \d+$/iu;
function voiceName(speaker: BackendSpeaker) {
  if (speaker.nameDisputed) {
    return "Unknown speaker";
  }
  const name = speaker.name?.trim();
  const index = remoteIndex(speaker.speakerId);
  if (index !== null && (!name || numbered.test(name))) {
    return speakerLabel(index);
  }
  return name || "Unknown speaker";
}
function isViewer(speaker: BackendSpeaker, viewerId?: string) {
  if (speaker.type !== "TEAM") {
    return false;
  }
  return viewerId ? speaker.userId === viewerId : speaker.isCurrentUser;
}

export function mapBackendUtteranceToLive(
  utterance: BackendUtterance,
  viewerId?: string
): LiveUtterance {
  const { speaker } = utterance;
  const self = isViewer(speaker, viewerId);
  const anonymous = unconfirmedRemoteIndex(speaker) !== null;
  return {
    id: utterance.utteranceId,
    speakerId: speaker.speakerId,
    speakerName: self ? "YOU" : voiceName(speaker),
    nameHint: anonymous ? introduction(utterance.text)?.hint : undefined,
    speakerType: mapSpeakerTypeToSide(speaker.type, self),
    confidence: utterance.speaker.confidence,
    text: utterance.text,
    timestamp: utterance.timestamp,
    topicId: utterance.topicId,
    isCommitment: false,
    hasAlert: false,
    hasMemory: false,
  };
}

export function mapBackendTopicToLive(topic: BackendTopicState): LiveTopic {
  return {
    id: topic.topicId,
    label: topic.label,
    startedAt: topic.lastUpdated,
  };
}

export function mapBackendCommitmentToLive(
  commitment: BackendCommitment
): LiveCommitment {
  return {
    id: commitment.id,
    text: commitment.statement,
    speakerId: commitment.speaker.speakerId,
    timestamp: commitment.timestamp,
    status: BACKEND_STATUS_TO_FRONTEND[commitment.status] ?? "TENTATIVE",
    sourceUtteranceId: commitment.utteranceId,
  };
}

export function mapSpeakerToParticipant(
  speaker: BackendSpeaker,
  viewerId?: string
): LiveParticipant {
  return {
    id: speaker.speakerId,
    name: voiceName(speaker),
    nameDisputed: speaker.nameDisputed,
    type: speaker.type,
    confidence: speaker.confidence,
    isSelf: isViewer(speaker, viewerId),
    isHost:
      speaker.type === "TEAM" && (speaker.isHost ?? speaker.isCurrentUser),
    isConnected: true,
    // VAD can assign a teammate a local speaker ID for a remote voice.
    remoteVoice:
      !(speaker.isHost || speaker.isCurrentUser) &&
      Array.isArray(speaker.diarizationIndices) &&
      speaker.diarizationIndices.length > 0 &&
      speaker.diarizationIndices.every(
        (index) => Number.isInteger(index) && index >= 1000 && index < 1999
      ),
  };
}

export function isCommitmentLedgerEvent(
  data: unknown
): data is BackendCommitmentLedgerEvent {
  if (data === null || typeof data !== "object") {
    return false;
  }
  const record = data as Record<string, unknown>;
  const eventType = record.type;
  return (
    typeof eventType === "string" &&
    (eventType === "insert" || eventType === "status_change") &&
    typeof record.commitment === "object" &&
    record.commitment !== null
  );
}

export function isBackendUtterance(data: unknown): data is BackendUtterance {
  if (data === null || typeof data !== "object") {
    return false;
  }
  return typeof (data as Record<string, unknown>).utteranceId === "string";
}

export function isBackendTopicState(data: unknown): data is BackendTopicState {
  if (data === null || typeof data !== "object") {
    return false;
  }
  const record = data as Record<string, unknown>;
  return typeof record.topicId === "string" && typeof record.label === "string";
}
