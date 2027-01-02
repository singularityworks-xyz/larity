import { Elysia } from "elysia";
import {
  AIBriefGeneratorService,
  BriefForbiddenError,
  BriefNotFoundError,
} from "meeting-mode";
import { z } from "zod";
import { isOwnerOrAdmin, requireAuth } from "../../middleware/auth";
import { ClientService } from "../clients/client.service";
import {
  ForbiddenError,
  MeetingService,
  NotFoundError,
} from "./meeting.service";
import type { MeetingQueryInput } from "./meeting.validator";
import {
  confirmSpeakerMappingSchema,
  createMeetingSchema,
  meetingExtractionSchema,
  meetingIdSchema,
  meetingInsightsQuerySchema,
  meetingQuerySchema,
  updateMeetingSchema,
} from "./meeting.validator";
import {
  briefHistoryQuery,
  readBriefHistory,
  saveBrief,
  saveBriefSchema,
} from "./review/brief-versions";
import { MeetingInsightsService } from "./review/meeting-insights.service";
import { TranscriptService } from "./review/transcript.service";
import {
  createTranscriptSchema,
  updateTranscriptSchema,
} from "./review/transcript.validator";
import {
  readTranscriptReview,
  transcriptReviewQuery,
} from "./review/transcript-review.service";
import { MeetingParticipantService } from "./sessions/meeting-participant.service";
import {
  createMeetingParticipantBaseSchema,
  meetingParticipantIdSchema,
  updateMeetingParticipantSchema,
} from "./sessions/meeting-participant.validator";

export const meetingsRoutes = new Elysia({ prefix: "/meetings" })
  .use(requireAuth)
  .get(
    "/",
    async ({ query, user, set }) => {
      if (!user?.orgId) {
        set.status = 403;
        return { success: false, error: "Workspace required" };
      }
      const meetings = await MeetingService.findAll(
        user.orgId,
        query as unknown as MeetingQueryInput
      );
      return { success: true, data: meetings };
    },
    { query: meetingQuerySchema }
  )
  .get(
    "/:id",
    async ({ params, query, user, set }) => {
      if (query.view === "header" && !user?.orgId) {
        set.status = 403;
        return { success: false, error: "Workspace required" };
      }
      const meeting =
        query.view === "header"
          ? await MeetingService.findHeader(params.id, user?.orgId ?? "")
          : await MeetingService.findById(params.id);
      if (!meeting) {
        set.status = 404;
        return { success: false, error: "Meeting not found" };
      }
      return { success: true, data: meeting };
    },
    {
      params: meetingIdSchema,
      query: z.object({ view: z.literal("header").optional() }),
    }
  )
  .get(
    "/:id/brief",
    async ({ params, user, set }) => {
      if (!user?.id) {
        set.status = 401;
        return { success: false, error: "Unauthorized" };
      }
      let brief: Awaited<
        ReturnType<typeof AIBriefGeneratorService.generateAndSaveBrief>
      >;
      try {
        brief = await AIBriefGeneratorService.generateAndSaveBrief(
          params.id,
          user.id
        );
      } catch (error) {
        if (error instanceof BriefNotFoundError) {
          set.status = 404;
          return { success: false, error: "Meeting not found" };
        }
        if (error instanceof BriefForbiddenError) {
          set.status = 403;
          return { success: false, error: "Forbidden" };
        }
        throw error;
      }
      if (!brief) {
        set.status = 202;
        return { success: false, error: "Brief generation in progress" };
      }

      return { success: true, data: brief };
    },
    { params: meetingIdSchema }
  )
  .post(
    "/",
    async ({ body, user, set }) => {
      if (
        !(
          user?.orgId &&
          (await ClientService.findById(body.clientId, user.orgId))
        )
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      try {
        const meeting = await MeetingService.create(body);
        return { success: true, data: meeting };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2003") {
          set.status = 400;
          return { success: false, error: "Invalid client reference" };
        }
        throw e;
      }
    },
    { body: createMeetingSchema }
  )
  .patch(
    "/:id",
    async ({ params, body, set }) => {
      try {
        const meeting = await MeetingService.update(params.id, body);
        return { success: true, data: meeting };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Meeting not found" };
        }
        throw e;
      }
    },
    { params: meetingIdSchema, body: updateMeetingSchema }
  )
  .delete(
    "/:id",
    async ({ params, user, set }) => {
      if (!(user?.orgId && isOwnerOrAdmin(user))) {
        set.status = 403;
        return {
          success: false,
          error: "Only workspace admins and owners can delete meetings.",
        };
      }
      try {
        const data = await MeetingService.delete(params.id, user.orgId);
        return { success: true, data, message: "Meeting deleted" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return {
            success: false,
            error: "Meeting not found or currently live",
          };
        }
        throw e;
      }
    },
    { params: meetingIdSchema }
  )
  .post(
    "/:id/start",
    async ({ params, set }) => {
      try {
        const meeting = await MeetingService.startMeeting(params.id);
        return { success: true, data: meeting };
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        if (err.code === "P2025" || err.message === "Meeting not found") {
          set.status = 404;
          return { success: false, error: "Meeting not found" };
        }
        throw e;
      }
    },
    { params: meetingIdSchema }
  )
  .post(
    "/:id/end",
    async ({ params, set }) => {
      try {
        const meeting = await MeetingService.endMeeting(params.id);
        return { success: true, data: meeting };
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        if (err.code === "P2025" || err.message === "Meeting not found") {
          set.status = 404;
          return { success: false, error: "Meeting not found" };
        }
        throw e;
      }
    },
    { params: meetingIdSchema }
  )
  .post(
    "/:id/cancel",
    async ({ params, set }) => {
      try {
        const meeting = await MeetingService.cancelMeeting(params.id);
        return { success: true, data: meeting };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Meeting not found" };
        }
        throw e;
      }
    },
    { params: meetingIdSchema }
  )
  .post(
    "/:id/extract",
    async ({ params, body, set }) => {
      try {
        const result = await MeetingService.extractFromMeeting(params.id, body);
        return { success: true, data: result };
      } catch (e: unknown) {
        const err = e as Error;
        if (err.message === "Meeting not found") {
          set.status = 404;
          return { success: false, error: "Meeting not found" };
        }
        throw e;
      }
    },
    { params: meetingIdSchema, body: meetingExtractionSchema }
  )
  .get(
    "/:id/participants",
    async ({ params }) => {
      const participants = await MeetingParticipantService.findByMeeting(
        params.id
      );
      return { success: true, data: participants };
    },
    { params: meetingIdSchema }
  )
  .post(
    "/:id/participants",
    async ({ params, body, set, user }) => {
      if (
        !(
          user?.orgId &&
          (await MeetingParticipantService.canAdd(
            params.id,
            user.orgId,
            body.clientMemberId
          ))
        )
      ) {
        set.status = 404;
        return { success: false, error: "Meeting or contact not found" };
      }
      try {
        const participant = await MeetingParticipantService.create({
          meetingId: params.id,
          ...body,
        });
        return { success: true, data: participant };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2002") {
          set.status = 409;
          return { success: false, error: "Already a participant" };
        }
        if (err.code === "P2003") {
          set.status = 400;
          return { success: false, error: "Invalid meeting or user reference" };
        }
        throw e;
      }
    },
    {
      params: meetingIdSchema,
      body: createMeetingParticipantBaseSchema.omit({ meetingId: true }),
    }
  )
  .patch(
    "/participants/:id",
    async ({ params, body, set }) => {
      try {
        const participant = await MeetingParticipantService.update(
          params.id,
          body
        );
        return { success: true, data: participant };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Participant not found" };
        }
        throw e;
      }
    },
    { params: meetingParticipantIdSchema, body: updateMeetingParticipantSchema }
  )
  .post(
    "/participants/:id/attended",
    async ({ params, set }) => {
      try {
        const participant = await MeetingParticipantService.markAttended(
          params.id
        );
        return { success: true, data: participant };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Participant not found" };
        }
        throw e;
      }
    },
    { params: meetingParticipantIdSchema }
  )
  .delete(
    "/participants/:id",
    async ({ params, set }) => {
      try {
        await MeetingParticipantService.remove(params.id);
        return { success: true, message: "Participant removed" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Participant not found" };
        }
        throw e;
      }
    },
    { params: meetingParticipantIdSchema }
  )
  .get(
    "/:id/transcript-review",
    async ({ params, query, user, set }) => {
      if (!user?.orgId) {
        set.status = 403;
        return { success: false, error: "Workspace required" };
      }
      const data = await readTranscriptReview(params.id, user.orgId, query);
      if (!data || data === "changed") {
        set.status = data === "changed" ? 409 : 404;
        return {
          success: false,
          error:
            data === "changed" ? "Transcript changed" : "Transcript not found",
        };
      }
      return { success: true, data };
    },
    { params: meetingIdSchema, query: transcriptReviewQuery }
  )
  .get(
    "/:id/transcript",
    async ({ params, set }) => {
      const transcript = await TranscriptService.findByMeeting(params.id);
      if (!transcript) {
        set.status = 404;
        return { success: false, error: "Transcript not found" };
      }
      return { success: true, data: transcript };
    },
    { params: meetingIdSchema }
  )
  .post(
    "/:id/transcript",
    async ({ params, body, set }) => {
      try {
        const transcript = await TranscriptService.create({
          meetingId: params.id,
          ...body,
        });
        return { success: true, data: transcript };
      } catch (e: unknown) {
        const err = e as Error;
        if (err.message === "Transcript already exists for this meeting") {
          set.status = 409;
          return {
            success: false,
            error: "Transcript already exists for this meeting",
          };
        }
        const prismaErr = e as { code?: string };
        if (prismaErr.code === "P2003") {
          set.status = 400;
          return { success: false, error: "Invalid meeting reference" };
        }
        throw e;
      }
    },
    {
      params: meetingIdSchema,
      body: createTranscriptSchema.omit({ meetingId: true }),
    }
  )
  .patch(
    "/:id/transcript",
    async ({ params, body, set }) => {
      try {
        const transcript = await TranscriptService.findByMeeting(params.id);
        if (!transcript) {
          set.status = 404;
          return { success: false, error: "Transcript not found" };
        }
        const updated = await TranscriptService.update(transcript.id, body);
        return { success: true, data: updated };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Transcript not found" };
        }
        throw e;
      }
    },
    { params: meetingIdSchema, body: updateTranscriptSchema }
  )
  .delete(
    "/:id/transcript",
    async ({ params, set }) => {
      try {
        const transcript = await TranscriptService.findByMeeting(params.id);
        if (!transcript) {
          set.status = 404;
          return { success: false, error: "Transcript not found" };
        }
        await TranscriptService.delete(transcript.id);
        return { success: true, message: "Transcript deleted" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Transcript not found" };
        }
        throw e;
      }
    },
    { params: meetingIdSchema }
  )
  .get(
    "/:id/processing-status",
    async ({ params, set }) => {
      const status = await MeetingService.getProcessingStatus(params.id);
      if (!status) {
        set.status = 404;
        return { success: false, error: "Meeting not found" };
      }
      return { success: true, data: status };
    },
    { params: meetingIdSchema }
  )
  .post(
    "/:id/reprocess",
    async ({ params, set, user }) => {
      if (!user?.id) {
        set.status = 401;
        return { success: false, error: "Unauthorized" };
      }
      try {
        const result = await MeetingService.reprocessMeeting(
          params.id,
          user.id
        );
        return { success: true, data: result };
      } catch (error) {
        set.status = 400;
        return {
          success: false,
          error: error instanceof Error ? error.message : "Reprocessing failed",
        };
      }
    },
    { params: meetingIdSchema }
  )
  .get(
    "/:id/brief-versions",
    async ({ params, query, user, set }) => {
      if (!user?.orgId) {
        set.status = 403;
        return { success: false, error: "Workspace required" };
      }
      return {
        success: true,
        data: await readBriefHistory(params.id, user.orgId, query),
      };
    },
    { params: meetingIdSchema, query: briefHistoryQuery }
  )
  .post(
    "/:id/brief-versions",
    async ({ params, user, set, body }) => {
      if (!user?.orgId) {
        set.status = 403;
        return { success: false, error: "Workspace required" };
      }
      const data = await saveBrief(params.id, user.orgId, body);
      if (data === "missing" || data === "conflict") {
        set.status = data === "missing" ? 404 : 409;
        return {
          success: false,
          error:
            data === "missing"
              ? "Meeting not found"
              : "A newer version is available. Copy your edits before reloading.",
        };
      }
      return { success: true, data };
    },
    { params: meetingIdSchema, body: saveBriefSchema }
  )
  .get(
    "/:id/insights",
    async ({ params }) => {
      const insights = await MeetingInsightsService.getInsights(params.id);
      return { success: true, data: insights };
    },
    {
      params: meetingIdSchema,
      query: meetingInsightsQuerySchema,
    }
  )
  .post(
    "/:id/speaker-mappings",
    async ({ params, body, set }) => {
      try {
        const deepgramIndex = body.deepgramIndex ?? body.index;
        if (!deepgramIndex) {
          set.status = 400;
          return {
            success: false,
            error: "Either deepgramIndex or index is required",
          };
        }
        const result = await MeetingService.confirmSpeakerMapping(
          params.id,
          deepgramIndex,
          body.clientMemberId
        );
        return { success: true, data: result };
      } catch (e: unknown) {
        if (e instanceof NotFoundError) {
          set.status = 404;
          return { success: false, error: e.message };
        }
        if (e instanceof ForbiddenError) {
          set.status = 403;
          return { success: false, error: e.message };
        }
        const err = e as { code?: string; message?: string };
        if (err.message === "Meeting not found") {
          set.status = 404;
          return { success: false, error: "Meeting not found" };
        }
        throw e;
      }
    },
    { params: meetingIdSchema, body: confirmSpeakerMappingSchema }
  );
