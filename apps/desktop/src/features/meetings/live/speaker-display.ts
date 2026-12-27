import { remoteIndex, speakerLabel } from "@larity/contracts/speakers";
import type { MeetingAlert } from "../alerts/types";
import type { LiveParticipant } from "./types";

export interface IdentityGuess {
  id: string;
  index: string;
  memberId: string;
  question: string;
  sessionId: string;
}
export function participantName(p: LiveParticipant, override?: string) {
  return p.type === "EXTERNAL" && p.confidence > 0
    ? p.name
    : (override ?? p.name);
}
export function readSuggestion(
  payload: unknown,
  sessionId: string
): IdentityGuess | null {
  if (!payload || typeof payload !== "object" || !sessionId) {
    return null;
  }
  const raw = payload as Record<string, unknown>;
  if (
    raw.sessionId !== sessionId ||
    typeof raw.deepgramIndex !== "string" ||
    typeof raw.clientMemberId !== "string" ||
    !raw.clientMemberId ||
    typeof raw.name !== "string" ||
    !raw.name.trim()
  ) {
    return null;
  }
  const voice = remoteIndex(raw.deepgramIndex);
  if (voice === null) {
    return null;
  }
  return {
    sessionId,
    id: `${sessionId}/${voice}`,
    index: String(voice),
    memberId: raw.clientMemberId,
    question: `Is ${speakerLabel(voice)} ${raw.name.trim()}?`,
  };
}
export function addSuggestion(previous: IdentityGuess[], guess: IdentityGuess) {
  return [
    ...previous.filter(
      (item) => item.sessionId === guess.sessionId && item.id !== guess.id
    ),
    guess,
  ];
}
export function withoutConfirmed(
  previous: IdentityGuess[],
  participant: LiveParticipant
) {
  if (!previous.length || participant.confidence <= 0) {
    return previous;
  }
  return previous.filter((item) => `spk_${item.index}` !== participant.id);
}
export function unidentifiedReminder(input: {
  sessionId: string;
  isHost: boolean;
  rosterSize: number;
  participants: LiveParticipant[];
  startedAt: number;
  now: number;
}): MeetingAlert | null {
  const { sessionId, isHost, rosterSize, participants, startedAt, now } = input;
  if (!(sessionId && isHost && rosterSize) || now - startedAt < 600_000) {
    return null;
  }
  const count = participants.filter(
    (p) =>
      p.type === "EXTERNAL" && p.confidence === 0 && remoteIndex(p.id) !== null
  ).length;
  if (!count) {
    return null;
  }
  return {
    id: `unidentified-speakers-${sessionId}`,
    category: "unidentified_speaker",
    severity: "low",
    title: "Review speaker names",
    message: `${count} ${count === 1 ? "voice is" : "voices are"} still unnamed. Match ${count === 1 ? "it" : "them"} to contacts in Participants.`,
    speakerType: "EXTERNAL",
    routing: "personal",
    isShared: false,
    timestamp: now,
    confidence: 1,
    triggerTier: 1,
  };
}
