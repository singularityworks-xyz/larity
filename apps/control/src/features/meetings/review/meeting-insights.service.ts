import { isMeetingAnalysis } from "@larity/db/meeting-analysis.types";
import { analysisSource } from "@larity/db/meeting-runtime";
import { type ReviewRow, reviewFindings } from "meeting-mode";
import { prisma } from "../../../lib/prisma";
import { recordAccess } from "../../meeting-records/record-access";
import { meetingAccess } from "../meeting-access";

export const MeetingInsightsService = {
  async getInsights(meetingId: string, userId: string) {
    const access = await meetingAccess(meetingId, userId);
    if (!access?.reviewScope) {
      return null;
    }
    const records = recordAccess(userId);
    const [recovery, decisions, tasks, openQuestions, importantPoints] =
      await Promise.all([
        prisma.$queryRaw<
          ReviewRow[]
        >`SELECT t."turnId", t.channel, t."offsetSamples", t.speaker, t.analysis, src."sourceRevoked"
         FROM canonical_turns t ${analysisSource}
         WHERE t."meetingId"=${meetingId} AND t.revision=1 AND t.analysis IS NOT NULL
           AND (t.analysis->>'state' NOT IN ('complete','filtered')
             OR t.analysis->'outcome' ? 'corrections')`,
        prisma.decision.findMany({
          where: { meetingId, ...records.read },
          orderBy: { createdAt: "desc" },
        }),
        prisma.task.findMany({
          where: { meetingId, ...records.tasks },
          include: { assignee: true },
          orderBy: { createdAt: "desc" },
        }),
        prisma.openQuestion.findMany({
          where: { meetingId, ...records.questions },
          include: { resolvedByDecision: true, assignee: true },
          orderBy: { createdAt: "desc" },
        }),
        prisma.importantPoint.findMany({
          where: { meetingId, ...records.points },
          include: { speaker: true },
          orderBy: { createdAt: "desc" },
        }),
      ]);

    // Read the authorized voice assignments after the checkpoints. A host
    // may have detached a teammate while the review was loading.
    const meeting = await prisma.meeting.findUnique({
      where: access.reviewScope,
      select: { summary: true, speakerMappings: true },
    });
    if (!meeting) {
      return null;
    }
    const rawSummary = meeting.summary;
    const analysis = isMeetingAnalysis(rawSummary) ? rawSummary : null;

    return {
      analysis,
      recovery: reviewFindings(recovery, userId, meeting.speakerMappings),
      decisions,
      tasks,
      openQuestions,
      importantPoints,
    };
  },
};
