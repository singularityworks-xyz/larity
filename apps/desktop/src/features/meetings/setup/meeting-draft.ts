import type { StartSessionResponse } from "../types";
import type { AudioChoices } from "./meeting-audio";

interface MeetingDetails {
  clientId: string;
  description: string;
  participantIds: string[];
  title: string;
}

export interface SetupDraft {
  audio: AudioChoices;
  details: MeetingDetails;
  selectedClientId: string;
  session: StartSessionResponse;
  startedAt: number;
}

export const setupDraftKey = (locationKey: string) =>
  ["meeting-setup-draft", locationKey] as const;
export const agendaDraftKey = (sessionId: string) =>
  ["meeting-agenda-draft", sessionId] as const;

export const MEETING_DRAFT_GC_TIME = 60 * 60 * 1000;

export function matchingSetupDraft(
  draft: SetupDraft | undefined,
  details: MeetingDetails
) {
  if (!draft) {
    return;
  }
  const saved = draft.details;
  if (
    saved.clientId === details.clientId &&
    saved.title === details.title &&
    saved.description === details.description &&
    saved.participantIds.length === details.participantIds.length &&
    saved.participantIds.every(
      (id, index) => id === details.participantIds[index]
    )
  ) {
    return draft;
  }
}

export interface MeetingFormDraft extends MeetingDetails {
  audio: AudioChoices;
  date: string;
  mode: "now" | "schedule";
  time: string;
}

export const meetingFormDraftKey = (locationKey: string) =>
  ["meeting-form-draft", locationKey] as const;
