import type { Prisma } from "@larity/db/prisma";
import type { RedisCommitment } from "./commitments";

import type {
  ExtractedDecision,
  ExtractedImportantPoint,
  ExtractedOpenQuestion,
  ExtractedTask,
} from "./extraction-llm";

export async function persistDecisionsTx(
  tx: Prisma.TransactionClient,
  clientId: string,
  meetingId: string,
  decisionsWithEmbeddings: Array<{
    d: ExtractedDecision;
    embedding: number[] | null;
  }>
): Promise<void> {
  for (const { d, embedding } of decisionsWithEmbeddings) {
    const created = await tx.decision.create({
      data: {
        clientId,
        meetingId,
        title: d.title,
        content: d.content,
        rationale: d.rationale || null,
        evidence: d.evidence || null,
        status: "ACTIVE",
        tags: d.tags,
      },
    });

    if (!embedding) {
      continue;
    }
    const vectorStr = `[${embedding.join(",")}]`;
    await tx.$executeRawUnsafe(
      "UPDATE decisions SET embedding = $1::vector WHERE id = $2",
      vectorStr,
      created.id
    );
  }
}

export async function persistTasksTx(
  tx: Prisma.TransactionClient,
  clientId: string,
  meetingId: string,
  tasks: ExtractedTask[],
  resolveUserOrParticipant: (hint: string | undefined) => string | null,
  parseOptionalDate: (dateStr: string | undefined | null) => Date | null
): Promise<void> {
  for (const t of tasks) {
    const assigneeId = resolveUserOrParticipant(t.assigneeHint);
    await tx.task.create({
      data: {
        clientId,
        meetingId,
        title: t.title,
        description: t.description || null,
        assigneeId,
        priority: t.priority,
        dueAt: parseOptionalDate(t.dueAt),
        status: "OPEN",
      },
    });
  }
}

export async function persistOpenQuestionsTx(
  tx: Prisma.TransactionClient,
  clientId: string,
  meetingId: string,
  questions: ExtractedOpenQuestion[],
  resolveUserOrParticipant: (hint: string | undefined) => string | null,
  parseOptionalDate: (dateStr: string | undefined | null) => Date | null
): Promise<void> {
  for (const q of questions) {
    const assigneeId = resolveUserOrParticipant(q.assigneeHint);
    await tx.openQuestion.create({
      data: {
        clientId,
        meetingId,
        question: q.question,
        context: q.context || null,
        assigneeId,
        dueAt: parseOptionalDate(q.dueAt),
        status: "OPEN",
      },
    });
  }
}

export async function persistImportantPointsTx(
  tx: Prisma.TransactionClient,
  clientId: string,
  meetingId: string,
  pointsWithEmbeddings: Array<{
    p: ExtractedImportantPoint;
    embedding: number[] | null;
  }>,
  resolveUserOrParticipant: (hint: string | undefined) => string | null
): Promise<void> {
  for (const { p, embedding } of pointsWithEmbeddings) {
    const speakerId = resolveUserOrParticipant(p.speakerHint);
    const created = await tx.importantPoint.create({
      data: {
        clientId,
        meetingId,
        speakerId,
        content: p.content,
        category: p.category,
        transcriptEvidence: p.transcriptEvidence || null,
      },
    });

    if (!embedding) {
      continue;
    }
    const vectorStr = `[${embedding.join(",")}]`;
    await tx.$executeRawUnsafe(
      "UPDATE important_points SET embedding = $1::vector WHERE id = $2",
      vectorStr,
      created.id
    );
  }
}

export async function persistCommitmentsTx(
  tx: Prisma.TransactionClient,
  clientId: string,
  meetingId: string,
  commitmentsWithEmbeddings: Array<{
    c: RedisCommitment;
    embedding: number[] | null;
  }>,
  resolveUserOrParticipant: (hint: string | undefined) => string | null
): Promise<void> {
  for (const { c, embedding } of commitmentsWithEmbeddings) {
    const speakerId =
      c.speaker.userId || resolveUserOrParticipant(c.speaker.name);
    const created = await tx.importantPoint.create({
      data: {
        clientId,
        meetingId,
        speakerId,
        content: c.statement,
        category: "COMMITMENT",
        commitmentStatus: c.status,
        transcriptEvidence: c.utteranceId || null,
      },
    });

    if (embedding) {
      const vectorStr = `[${embedding.join(",")}]`;
      await tx.$executeRawUnsafe(
        "UPDATE important_points SET embedding = $1::vector WHERE id = $2",
        vectorStr,
        created.id
      );
    }
  }
}
