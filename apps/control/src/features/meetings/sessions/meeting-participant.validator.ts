import { z } from "zod";

export const MeetingParticipantRole = z.enum([
  "HOST",
  "PARTICIPANT",
  "OBSERVER",
]);
export type MeetingParticipantRole = z.infer<typeof MeetingParticipantRole>;

const betterAuthId = z
  .string()
  .length(32, "Invalid user ID")
  .regex(/^[a-zA-Z0-9]+$/, "Invalid user ID");

export const meetingParticipantIdSchema = z.object({
  id: z.uuid("Invalid meeting participant ID"),
});

export const meetingParticipantParamsSchema = z.object({
  meetingId: z.uuid("Invalid meeting ID"),
});

export const createMeetingParticipantBaseSchema = z.object({
  meetingId: z.uuid("Invalid meeting ID"),
  userId: betterAuthId.optional(),
  externalName: z.string().trim().min(1).max(255).optional(),
  externalEmail: z.email().optional(),
  role: MeetingParticipantRole.default("PARTICIPANT"),
});

function validInvite(data: {
  userId?: string;
  externalName?: string;
  externalEmail?: string;
}) {
  return data.userId
    ? !(data.externalName || data.externalEmail)
    : !!data.externalName;
}
const inviteMessage = "Provide an internal user or a named external guest.";
export const createMeetingParticipantSchema =
  createMeetingParticipantBaseSchema.refine(validInvite, inviteMessage);
export const inviteMeetingParticipantSchema = createMeetingParticipantBaseSchema
  .omit({ meetingId: true })
  .refine(validInvite, inviteMessage);

export const updateMeetingParticipantSchema = z.object({
  role: MeetingParticipantRole.optional(),
  attendedAt: z.coerce.date().optional(),
});

export const meetingParticipantQuerySchema = z
  .object({
    meetingId: z.uuid().optional(),
    userId: betterAuthId.optional(),
    role: MeetingParticipantRole.optional(),
  })
  .optional();

export type CreateMeetingParticipantInput = z.infer<
  typeof createMeetingParticipantSchema
>;
export type UpdateMeetingParticipantInput = z.infer<
  typeof updateMeetingParticipantSchema
>;
