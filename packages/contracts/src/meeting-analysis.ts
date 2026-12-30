export type KeyMomentCategory =
  | "DECISION"
  | "TASK"
  | "RISK"
  | "COMMITMENT"
  | "WARNING"
  | "INSIGHT"
  | "OPPORTUNITY";

export interface MeetingKeyMoment {
  category: KeyMomentCategory;
  description: string;
  timestamp: number; // seconds from start
}
export interface MeetingSpeakerStats {
  assignedQuestionCount: number;
  commitmentCount: number;
  name: string;
  participantId?: string;
  role: "TEAM_MEMBER" | "EXTERNAL" | "UNKNOWN";
  speakerLabel: string;
  talkTimePercent: number;
  utteranceCount: number;
}

export interface MeetingAnalysis {
  clientSentiment:
    | "ENTHUSIASTIC"
    | "INTERESTED"
    | "NEUTRAL"
    | "SKEPTICAL"
    | "HOSTILE";
  durationSeconds: number;
  generatedAt: string;
  keyMoments: MeetingKeyMoment[];
  outcome: string;
  participantCount: number;
  prose: string;
  purpose: string;
  schemaVersion: 1;
  speakers: MeetingSpeakerStats[];
  tone: "POSITIVE" | "NEUTRAL" | "TENSE" | "MIXED";
}
