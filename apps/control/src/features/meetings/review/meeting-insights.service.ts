import { isMeetingAnalysis } from "@larity/db/meeting-analysis.types";
import { type ReviewRow, reviewFindings } from "meeting-mode";
import { prisma } from "../../../lib/prisma";

export const MeetingInsightsService = {
  async getInsights(meetingId: string, userId: string) {
    const actor = await prisma.user.findUnique({
      where: { id: userId },
      select: { orgId: true },
    });
    if (!actor?.orgId) {
      return null;
    }
    const meeting = await prisma.meeting.findUnique({
      where: {
        id: meetingId,
        client: { orgId: actor.orgId },
        participants: { some: { userId } },
      },
      select: { summary: true },
    });
    if (!meeting) {
      return null;
    }
    const [recovery, decisions, tasks, openQuestions, importantPoints] =
      await Promise.all([
        prisma.$queryRaw<
          ReviewRow[]
        >`SELECT t."turnId", t.channel, t."offsetSamples", t.speaker, t.analysis
         FROM canonical_turns t
         WHERE t."meetingId"=${meetingId} AND t.revision=1 AND t.analysis IS NOT NULL
           AND (t.analysis->>'state' NOT IN ('complete','filtered')
             OR t.analysis->'outcome' ? 'corrections')`,
        prisma.decision.findMany({
          where: { meetingId },
          orderBy: { createdAt: "desc" },
        }),
        prisma.task.findMany({
          where: { meetingId },
          include: { assignee: true },
          orderBy: { createdAt: "desc" },
        }),
        prisma.openQuestion.findMany({
          where: { meetingId },
          include: { resolvedByDecision: true, assignee: true },
          orderBy: { createdAt: "desc" },
        }),
        prisma.importantPoint.findMany({
          where: { meetingId },
          include: { speaker: true },
          orderBy: { createdAt: "desc" },
        }),
      ]);

    const rawSummary = meeting?.summary;
    const analysis = isMeetingAnalysis(rawSummary) ? rawSummary : null;

    return {
      analysis,
      recovery: reviewFindings(recovery, userId),
      decisions,
      tasks,
      openQuestions,
      importantPoints,
    };
  },
};
