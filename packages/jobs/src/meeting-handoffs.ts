import type { PreMeetingBriefJobData, SummaryJobData } from "./schemas";

export const TRANSCRIBE_QUEUE = "meeting.transcribe";
export const SUMMARY_QUEUE = "meeting.summary";
export const AUDIO_CLEANUP_QUEUE = "meeting.cleanupAudio";
export const CLIENT_PERSONA_QUEUE = "client.personaExtraction";
export const PRE_MEETING_BRIEF_QUEUE = "meeting.preMeetingBrief";
export const REGISTERED_WORKER_QUEUE_NAMES = [
  TRANSCRIBE_QUEUE,
  SUMMARY_QUEUE,
  AUDIO_CLEANUP_QUEUE,
  CLIENT_PERSONA_QUEUE,
  PRE_MEETING_BRIEF_QUEUE,
] as const;

export function enqueuePreMeetingBrief(
  queue: {
    add(
      name: string,
      data: PreMeetingBriefJobData,
      options: { jobId: string }
    ): Promise<unknown>;
  },
  meetingId: string
): Promise<unknown> {
  return queue.add(
    "generate",
    { meetingId },
    { jobId: `pre-meeting-brief-${meetingId}` }
  );
}

export function summaryJobId({
  meetingId,
  sessionId,
  revision = 1,
}: SummaryJobData) {
  return `summary-${meetingId}-${sessionId}-${revision}`;
}

export async function enqueueTranscriptionSummary(
  queue: {
    getJob?: (
      id: string
    ) => Promise<
      { isFailed(): Promise<boolean>; retry(): Promise<unknown> } | undefined
    >;
    add(
      name: string,
      data: SummaryJobData,
      options: { jobId: string }
    ): Promise<unknown>;
  },
  data: SummaryJobData
): Promise<unknown> {
  const jobId = summaryJobId(data);
  const existing = await queue.getJob?.(jobId);
  if (existing) {
    if (await existing.isFailed()) {
      return existing.retry();
    }
    return existing;
  }
  return queue.add(SUMMARY_QUEUE, data, { jobId });
}
