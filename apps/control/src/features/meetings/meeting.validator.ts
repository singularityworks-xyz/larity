import { z } from "zod";
import { paginationSchema } from "../../lib/pagination";
import { accountId } from "../../lib/user-id";

export const MeetingStatus = z.enum([
  "SCHEDULED",
  "LIVE",
  "ENDED",
  "CANCELLED",
]);
export type MeetingStatus = z.infer<typeof MeetingStatus>;

export const meetingIdSchema = z.object({
  id: z.uuid("Invalid meeting ID"),
});

export const createMeetingSchema = z.object({
  clientId: z.uuid("Invalid client ID"),
  title: z
    .string()
    .max(255, "Title must be less than 255 characters")
    .optional()
    .transform((val) => val?.trim() || "Untitled meeting"),
  description: z.string().max(2000).optional(),
  agenda: z.string().max(5000).optional(),
  scheduledAt: z.coerce.date().optional(),
  calendarEventId: z.string().max(255).optional(),
});

export const updateMeetingSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).optional().nullable(),
  agenda: z.string().max(5000).optional().nullable(),
  status: MeetingStatus.optional(),
  scheduledAt: z.coerce.date().optional().nullable(),
  startedAt: z.coerce.date().optional().nullable(),
  endedAt: z.coerce.date().optional().nullable(),
  calendarEventId: z.string().max(255).optional().nullable(),
  summary: z.string().max(10_000).optional().nullable(),
});

export const meetingQuerySchema = z
  .object({
    clientId: z.uuid().optional(),
    status: MeetingStatus.optional(),
    search: z.string().trim().max(255).optional(),
    scheduledAfter: z.coerce.date().optional(),
    scheduledBefore: z.coerce.date().optional(),
  })
  .extend(paginationSchema.shape)
  .optional();

export const meetingExtractionSchema = z.object({
  decisions: z
    .array(
      z.object({
        title: z.string().min(1).max(255),
        content: z.string().min(1),
        rationale: z.string().optional(),
        evidence: z.string().optional(),
        tags: z.array(z.string()).default([]),
      })
    )
    .default([]),
  tasks: z
    .array(
      z.object({
        title: z.string().min(1).max(255),
        description: z.string().optional(),
        assigneeId: accountId.optional(),
        dueAt: z.coerce.date().optional(),
        priority: z
          .enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"])
          .default("MEDIUM"),
      })
    )
    .default([]),
  openQuestions: z
    .array(
      z.object({
        question: z.string().min(1).max(2000),
        context: z.string().optional(),
        assigneeId: accountId.optional(),
        dueAt: z.coerce.date().optional(),
      })
    )
    .default([]),
  importantPoints: z
    .array(
      z.object({
        content: z.string().min(1).max(5000),
        category: z
          .enum([
            "COMMITMENT",
            "CONSTRAINT",
            "INSIGHT",
            "WARNING",
            "RISK",
            "OPPORTUNITY",
          ])
          .default("INSIGHT"),
        speakerId: accountId.optional(),
        transcriptEvidence: z.string().optional(),
      })
    )
    .default([]),
  summary: z.string().max(10_000).optional(),
});

export type CreateMeetingInput = z.infer<typeof createMeetingSchema>;
export type UpdateMeetingInput = z.infer<typeof updateMeetingSchema>;
export type MeetingExtractionInput = z.infer<typeof meetingExtractionSchema>;
export type MeetingQueryInput = z.infer<typeof meetingQuerySchema>;

export const meetingInsightsQuerySchema = z.object({
  category: z
    .enum([
      "COMMITMENT",
      "CONSTRAINT",
      "INSIGHT",
      "WARNING",
      "RISK",
      "OPPORTUNITY",
    ])
    .optional(),
});
export type MeetingInsightsQueryInput = z.infer<
  typeof meetingInsightsQuerySchema
>;

const voiceIndex = z.string().regex(/^(?:spk_)?(?:0|[1-9]\d{0,2}|1\d{3})$/u);

export const confirmSpeakerMappingSchema = z
  .object({
    deepgramIndex: voiceIndex.optional(),
    index: voiceIndex.optional(),
    clientMemberId: z.string().uuid("Invalid client member ID"),
  })
  .refine(
    (data) => (data.deepgramIndex !== undefined) !== (data.index !== undefined),
    {
      message: "Provide exactly one speaker index",
      path: [],
    }
  );
export type ConfirmSpeakerMappingInput = z.infer<
  typeof confirmSpeakerMappingSchema
>;
