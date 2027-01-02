import {
  remoteIndex,
  speakerLabel,
  speakerRoleChange,
} from "@larity/contracts/speakers";
import type { MeetingAlert } from "../alerts/types";
import { mapSpeakerToParticipant } from "./mappers";
import type { LiveParticipant } from "./types";

export interface IdentityGuess {
  id: string;
  index: string;
  memberId: string;
  question: string;
  sessionId: string;
}
export function participantName(p: LiveParticipant, override?: string) {
  if (p.nameDisputed) {
    return "Unknown speaker";
  }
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
  if (
    !previous.length ||
    (participant.confidence <= 0 && !participant.nameDisputed)
  ) {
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

export function readRoleChange(
  data: unknown,
  sessionId: string,
  viewerId?: string
) {
  const result = speakerRoleChange.safeParse(data);
  if (!result.success || result.data.sessionId !== sessionId) {
    return null;
  }
  const { previousId, speakers } = result.data;
  const participants = speakers.map((s) =>
    mapSpeakerToParticipant(s, viewerId)
  );
  return {
    previousId,
    participants,
    roster: (previous: LiveParticipant[]) =>
      participants.reduce(
        (rows, p) => updateSpeakerRoster(rows, p, previousId),
        previous
      ),
    guesses: (previous: IdentityGuess[]) =>
      participants.reduce(withoutConfirmed, previous),
  };
}

export function updateSpeakerRoster(
  previous: LiveParticipant[],
  participant: LiveParticipant,
  priorId?: string
) {
  const index = previous.findIndex((p) => p.id === participant.id);
  // Detaching a teammate can split their slots across several external rows.
  // The first correction retires the old identity. Later slots stay distinct.
  const retired =
    priorId && priorId !== participant.id && participant.type === "EXTERNAL"
      ? previous.findIndex(
          (p) =>
            p.id === priorId && p.type === "TEAM" && p.remoteVoice && !p.isHost
        )
      : -1;
  const updated = [...previous];
  if (index >= 0) {
    updated[index] = participant;
    if (retired >= 0) {
      updated.splice(retired, 1);
    }
  } else if (retired >= 0) {
    updated[retired] = participant;
  } else {
    updated.push(participant);
  }
  return updated;
}
