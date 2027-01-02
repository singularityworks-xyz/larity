import { Elysia } from "elysia";
import {
  AIBriefGeneratorService,
  BriefForbiddenError,
  BriefNotFoundError,
} from "meeting-mode";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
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
import { meetingAccess } from "./meeting-access";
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
  inviteMeetingParticipantSchema,
  meetingParticipantIdSchema,
  updateMeetingParticipantSchema,
} from "./sessions/meeting-participant.validator";

function missing(set: { status?: number | string }, label = "Meeting") {
  set.status = 404;
  return { success: false, error: `${label} not found` };
}

export const meetingsRoutes = new Elysia({ prefix: "/meetings" })
  .use(requireAuth)
  .get(
    "/",
    async ({ query, user, set }) => {
      set.headers["cache-control"] = "private, no-store";
      if (!user?.id) {
        return missing(set);
      }
      const meetings = await MeetingService.findAll(
        user.id,
        query as unknown as MeetingQueryInput
      );
      return { success: true, data: meetings };
    },
    { query: meetingQuerySchema }
  )
  .get(
    "/:id",
    async ({ params, set, user, query }) => {
      set.headers["cache-control"] = "private, no-store";
      const meeting =
        query.view === "header"
          ? await MeetingService.findHeader(params.id, user?.id)
          : await MeetingService.findById(params.id, user?.id);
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
    async ({ body, set, user }) => {
      if (!user?.id) {
        return missing(set);
      }
      try {
        const meeting = await MeetingService.create(body, user.id);
        return { success: true, data: meeting };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2003" || err.code === "P2025") {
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
    async ({ params, body, set, user }) => {
      try {
        const meeting = await MeetingService.update(params.id, body, user?.id);
        if (!meeting) {
          return missing(set);
        }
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
    async ({ params, set, user }) => {
      try {
        const deleted = await MeetingService.delete(params.id, user?.id);
        if (deleted === null) {
          return missing(set);
        }
        if (!deleted) {
          set.status = 409;
          return {
            success: false,
            error: "Only empty, unstarted meetings can be deleted",
          };
        }
        return { success: true, message: "Meeting deleted" };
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
    "/:id/start",
    async ({ params, set, user }) => {
      try {
        const meeting = await MeetingService.startMeeting(params.id, user?.id);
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
    async ({ params, set, user }) => {
      try {
        const meeting = await MeetingService.endMeeting(params.id, user?.id);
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
    async ({ params, set, user }) => {
      try {
        const meeting = await MeetingService.cancelMeeting(params.id, user?.id);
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
    "/:id/extract",
    async ({ params, body, set, user }) => {
      try {
        const result = await MeetingService.extractFromMeeting(
          params.id,
          body,
          user?.id
        );
        return { success: true, data: result };
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        if (err.code === "P2025" || err.message === "Meeting not found") {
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
    async ({ params, user, set }) => {
      const participants = await MeetingParticipantService.findByMeeting(
        params.id,
        user?.id
      );
      if (!participants) {
        return missing(set);
      }
      return { success: true, data: participants };
    },
    { params: meetingIdSchema }
  )
  .post(
    "/:id/participants",
    async ({ params, body, set, user }) => {
      try {
        const participant = await MeetingParticipantService.create(
          {
            ...body,
            meetingId: params.id,
          },
          user?.id
        );
        if (!participant) {
          return missing(set, "Participant");
        }
        return { success: true, data: participant };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2002") {
          set.status = 409;
          return { success: false, error: "User is already a participant" };
        }
        if (err.code === "P2003" || err.code === "P2025") {
          set.status = 400;
          return { success: false, error: "Invalid meeting or user reference" };
        }
        throw e;
      }
    },
    {
      params: meetingIdSchema,
      body: inviteMeetingParticipantSchema,
    }
  )
  .patch(
    "/participants/:id",
    async ({ params, body, set, user }) => {
      try {
        const participant = await MeetingParticipantService.update(
          params.id,
          body,
          user?.id
        );
        if (!participant) {
          return missing(set, "Participant");
        }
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
    async ({ params, set, user }) => {
      try {
        const participant = await MeetingParticipantService.markAttended(
          params.id,
          user?.id
        );
        if (!participant) {
          return missing(set, "Participant");
        }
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
    async ({ params, set, user }) => {
      try {
        if (!(await MeetingParticipantService.remove(params.id, user?.id))) {
          return missing(set, "Participant");
        }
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
    "/:id/transcript",
    async ({ params, set, user }) => {
      set.headers["cache-control"] = "private, no-store";
      const transcript = await TranscriptService.findByMeeting(
        params.id,
        user?.id
      );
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
    async ({ params, body, set, user }) => {
      try {
        const transcript = await TranscriptService.create(
          {
            ...body,
            meetingId: params.id,
          },
          user?.id
        );
        if (!transcript) {
          return missing(set, "Transcript");
        }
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
        if (prismaErr.code === "P2025") {
          return missing(set, "Transcript");
        }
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
    async ({ params, body, set, user }) => {
      try {
        const updated = await TranscriptService.update(
          params.id,
          body,
          user?.id
        );
        if (!updated) {
          return missing(set, "Transcript");
        }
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
    async ({ params, set, user }) => {
      try {
        if (!(await TranscriptService.delete(params.id, user?.id))) {
          return missing(set, "Transcript");
        }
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
    async ({ params, set, user }) => {
      set.headers["cache-control"] = "private, no-store";
      const status = await MeetingService.getProcessingStatus(
        params.id,
        user?.id
      );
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
    "/:id/transcript-review",
    async ({ params, query, user, set }) => {
      set.headers["cache-control"] = "private, no-store";
      const access = await meetingAccess(params.id, user?.id);
      if (!(access?.reviewScope && user?.id)) {
        return missing(set);
      }
      const data = await readTranscriptReview(
        params.id,
        access.orgId,
        user.id,
        query
      );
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
    "/:id/brief-versions",
    async ({ params, query, user, set }) => {
      set.headers["cache-control"] = "private, no-store";
      const access = await meetingAccess(params.id, user?.id);
      if (!(access?.reviewScope && user?.id)) {
        return missing(set);
      }
      return {
        success: true,
        data: await readBriefHistory(params.id, access.orgId, user.id, query),
      };
    },
    { params: meetingIdSchema, query: briefHistoryQuery }
  )
  .post(
    "/:id/brief-versions",
    async ({ params, user, set, body }) => {
      set.headers["cache-control"] = "private, no-store";
      const access = await meetingAccess(params.id, user?.id);
      if (!(access?.reviewScope && user?.id)) {
        return missing(set);
      }
      const data = await saveBrief(params.id, access.orgId, user.id, body);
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
    async ({ params, user, set }) => {
      set.headers["cache-control"] = "private, no-store";
      if (!user?.id) {
        set.status = 401;
        return { success: false, error: "Unauthorized" };
      }
      const insights = await MeetingInsightsService.getInsights(
        params.id,
        user.id
      );
      if (!insights) {
        set.status = 404;
        return { success: false, error: "Meeting not found" };
      }
      return { success: true, data: insights };
    },
    {
      params: meetingIdSchema,
      query: meetingInsightsQuerySchema,
    }
  )
  .post(
    "/:id/speaker-mappings",
    async ({ params, body, set, user }) => {
      if (!user?.id) {
        set.status = 401;
        return { success: false, error: "Unauthorized" };
      }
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
          body.clientMemberId,
          user.id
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
