import type { PreMeetingBriefJobData } from "@larity/jobs";
import { PRE_MEETING_BRIEF_QUEUE } from "@larity/jobs/meeting-handoffs";
import type { Job } from "bullmq";
import { AIBriefGeneratorService } from "meeting-mode";
import { BaseWorker } from "../../runtime/worker";

export class PreMeetingBriefWorker extends BaseWorker {
  constructor() {
    super(PRE_MEETING_BRIEF_QUEUE);
  }

  async process(job: Job<PreMeetingBriefJobData>): Promise<void> {
    const { meetingId } = job.data;
    this.log.info({ meetingId }, "Generating pre-meeting brief...");

    try {
      const brief =
        await AIBriefGeneratorService.generateAndSaveBrief(meetingId);
      if (!brief) {
        throw new Error(
          "Brief is locked or its source changed. Retry generation."
        );
      }
      const { prisma } = await import("@larity/db/client");
      const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        include: {
          participants: {
            where: { role: "HOST" },
            take: 1,
          },
        },
      });

      const hostId = meeting?.participants[0]?.userId;
      if (hostId) {
        try {
          const { publish } = await import("@larity/db/redis");
          await publish(`user_notifications:${hostId}`, {
            type: "PRE_MEETING_BRIEF_READY",
            meetingId: meeting.id,
            message: "Your AI pre-meeting brief is ready.",
          });
        } catch (error) {
          this.log.warn(
            { meetingId, error },
            "Brief saved, but notification publish failed"
          );
        }
      }

      this.log.info({ meetingId }, "Successfully generated pre-meeting brief");
    } catch (error) {
      this.log.error(
        { meetingId, error },
        "Failed to generate pre-meeting brief"
      );
      throw error;
    }
  }
}
