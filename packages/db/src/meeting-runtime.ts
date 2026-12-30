import { Prisma } from "../prisma/generated/prisma/client";
import { prisma } from "./client";

interface Scope {
  meetingId: string;
  orgId: string;
}
export interface Lease extends Scope {
  generation: number;
  owner: string;
}

function scoped({ meetingId, orgId }: Scope) {
  return Prisma.sql`r."meetingId"=${meetingId} AND EXISTS (
 SELECT 1 FROM meetings m JOIN clients c ON c.id=m."clientId"
 WHERE m.id=r."meetingId" AND c."orgId"=${orgId})`;
}
function owned(lease: Lease) {
  return Prisma.sql`${scoped(lease)} AND r.owner=${lease.owner}
 AND r.generation=${lease.generation} AND r."leaseUntil">clock_timestamp()`;
}

const releasePattern = /^[a-f0-9]{64}$/;
export class MeetingCapacityError extends Error {}

export async function checkAdmission(db: Prisma.TransactionClient = prisma) {
  const release = process.env.LARITY_RELEASE;
  const policy = await db.meetingAdmission.findUnique({ where: { id: 1 } });
  if (
    !(release && policy) ||
    (process.env.NODE_ENV === "production" &&
      !(
        releasePattern.test(release) && releasePattern.test(policy.evidence)
      )) ||
    policy.release !== release ||
    policy.capacity === 0 ||
    (await db.meetingRuntime.count({
      where: { state: { in: ["LIVE", "DRAINING"] } },
    })) >= policy.capacity
  ) {
    throw new MeetingCapacityError("Meeting capacity unavailable");
  }
}

// Preloading can race with a removal, role edit or organization transfer.
// Lock the existing grant and its organization until the transition commits.
function hostSeat(meetingId: string, hostId: string) {
  return Prisma.sql`SELECT p.id,c."orgId" FROM meeting_participants p
 JOIN meetings m ON m.id=p."meetingId"
 JOIN clients c ON c.id=m."clientId"
 JOIN users u ON u.id=p."userId" AND u."orgId"=c."orgId"
 WHERE m.id=${meetingId} AND p."userId"=${hostId} AND p.role='HOST'
 FOR UPDATE OF p FOR SHARE OF m,c,u`;
}

// Server configuration alone selects the contract. Legacy and imported
// recordings have no recorded choice and retain the old behavior.
export function currentAlertContract() {
  const mode = process.env.LIVE_ALERT_MODE || "baseline";
  if (mode !== "baseline" && mode !== "shadow" && mode !== "grouped") {
    throw new Error("Unknown alert contract");
  }
  return `${mode}-v1`;
}

export function reserveMeeting(
  scope: Scope,
  hostId: string,
  sessionId: string
) {
  return acquire(scope, "awaiting-host", { hostId, sessionId });
}
export function claimMeeting(scope: Scope, owner: string) {
  return acquire(scope, owner);
}
async function acquire(
  scope: Scope,
  owner: string,
  reservation?: { hostId: string; sessionId: string }
): Promise<Lease | null> {
  const sessionId = reservation?.sessionId;
  const contract = currentAlertContract();
  return await prisma.$transaction(async (tx) => {
    let seat: string | undefined;
    if (reservation) {
      // The operator changes admission under the same transaction lock.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(731013,1)`;
      await checkAdmission(tx);
      const [member] = await tx.$queryRaw<
        { id: string; orgId: string }[]
      >`${hostSeat(scope.meetingId, reservation.hostId)}`;
      if (!member || member.orgId !== scope.orgId) {
        return null;
      }
      seat = member.id;
    }
    await tx.$executeRaw`INSERT INTO meeting_runtimes ("meetingId","sessionId")
   SELECT m.id,${sessionId ?? null} FROM meetings m JOIN clients c ON c.id=m."clientId"
   WHERE m.id=${scope.meetingId} AND c."orgId"=${scope.orgId} AND m.status='SCHEDULED'
   ON CONFLICT DO NOTHING`;
    const [row] = await tx.$queryRaw<{ generation: number }[]>`
   UPDATE meeting_runtimes r SET owner=${owner},generation=generation+1,
    "leaseUntil"=clock_timestamp()+CASE WHEN ${sessionId !== undefined} THEN interval '0 seconds' ELSE interval '15 seconds' END,
    "alertContract"=CASE WHEN state='CREATED' THEN ${contract} ELSE "alertContract" END,
    state=CASE WHEN state='CREATED' THEN 'LIVE' ELSE state END
   WHERE ${scoped(scope)} AND (r."alertContract" IS NULL OR r."alertContract"=${contract})
     AND (${sessionId === undefined} OR (state='CREATED' AND "sessionId"=${sessionId ?? null})) AND (state='CREATED' OR
    (state IN ('LIVE','DRAINING') AND "leaseUntil"<=clock_timestamp()))
   RETURNING generation`;
    if (!row) {
      return null;
    }
    if (seat) {
      await tx.meetingParticipant.update({
        where: { id: seat, role: "HOST" },
        data: { attendedAt: new Date() },
      });
    }
    if (row.generation === 1) {
      await tx.meeting.update({
        where: { id: scope.meetingId, status: "SCHEDULED" },
        data: { status: "LIVE", startedAt: new Date() },
      });
    }
    return {
      meetingId: scope.meetingId,
      orgId: scope.orgId,
      owner,
      generation: row.generation,
    };
  });
}

// Only used on takeover. Reserve earlier labels even if the speaker was
// never named, or the mapping predates the current sidebar format.
export async function reservedRemoteSpeakers(
  lease: Lease,
  sessionId: string
): Promise<number> {
  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    SELECT COALESCE((
      SELECT max(slot::int)-999 FROM (
        SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.speaker->'diarizationIndices')='array'
          THEN t.speaker->'diarizationIndices' ELSE '[]'::jsonb END) AS slot
        FROM canonical_turns t WHERE t."meetingId"=r."meetingId" AND t.channel=1
        UNION ALL
        SELECT regexp_replace(key, '^spk_', '') FROM jsonb_object_keys(
          CASE WHEN jsonb_typeof(m."speakerMappings")='object'
          THEN m."speakerMappings" ELSE '{}'::jsonb END) AS key
      ) slots WHERE slot ~ '^1[0-9]{3}$' AND slot <> '1999'
    ),0)::int AS count
    FROM meeting_runtimes r JOIN meetings m ON m.id=r."meetingId"
    WHERE ${owned(lease)} AND r."sessionId"=${sessionId} AND r.state='LIVE'`;
  if (!row) {
    throw new Error(
      "Cannot restore speakers without the current meeting lease"
    );
  }
  return row.count;
}

export async function renewOwnership(lease: Lease) {
  const [row] = await prisma.$queryRaw<
    { state: "LIVE" | "DRAINING" }[]
  >`UPDATE meeting_runtimes r
  SET "leaseUntil"=clock_timestamp()+interval '15 seconds'
  WHERE ${owned(lease)} AND state IN ('LIVE','DRAINING') RETURNING state`;
  return row?.state;
}

export async function renewMeeting(lease: Lease) {
  return Boolean(await renewOwnership(lease));
}

// The cleanup deadline must survive a crash between draining and sealing.
export function drainMeeting(lease: Lease) {
  return startDrain(lease.meetingId, owned(lease));
}

export function requestDrain(
  meetingId: string,
  sessionId: string,
  hostId: string
) {
  return startDrain(
    meetingId,
    Prisma.sql`r."meetingId"=${meetingId} AND r."sessionId"=${sessionId} AND EXISTS(${hostSeat(meetingId, hostId)})`
  );
}

async function startDrain(meetingId: string, predicate: Prisma.Sql) {
  return await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ revision: number; deleteBy: Date }[]>`
  UPDATE meeting_runtimes r SET state='DRAINING',
   "endedAt"=coalesce("endedAt",statement_timestamp()),
   "deleteBy"=coalesce("deleteBy",statement_timestamp()+interval '3 hours')
  WHERE ${predicate} AND state IN ('LIVE','DRAINING')
  RETURNING revision,"deleteBy"`;
    if (!row) {
      return false;
    }
    const key = {
      meetingId,
      revision: row.revision,
      stage: "CLEANUP",
    } as const;
    await tx.meetingStage.upsert({
      where: { meetingId_revision_stage: key },
      update: {},
      create: {
        ...key,
        dispatch: {
          create: { availableAt: new Date(row.deleteBy.getTime() - 300_000) },
        },
      },
    });
    return true;
  });
}

async function nextOffset(
  tx: Prisma.TransactionClient,
  meetingId: string,
  channel: number
) {
  const last = await tx.recordingSegment.findFirst({
    where: { meetingId, channel },
    orderBy: { offsetSamples: "desc" },
    select: { offsetSamples: true, lengthSamples: true },
  });
  return last ? last.offsetSamples + BigInt(last.lengthSamples) : 0n;
}

export async function recordingCheckpoint(lease: Lease) {
  return await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ state: "LIVE" | "DRAINING" }[]>`
 SELECT state FROM meeting_runtimes r WHERE ${owned(lease)} FOR SHARE`;
    const [runtime] = rows;
    if (!runtime) {
      return null;
    }
    return {
      state: runtime.state,
      mic: await nextOffset(tx, lease.meetingId, 0),
      system: await nextOffset(tx, lease.meetingId, 1),
    };
  });
}

type Segment = {
  channel: 0 | 1;
  offsetSamples: bigint;
  lengthSamples: number;
} & ({ kind: "gap"; reason: string } | { kind: "audio"; objectKey: string });

export async function recordSegment(lease: Lease, segment: Segment) {
  const { meetingId, generation } = lease;
  const { channel, offsetSamples, lengthSamples } = segment;
  const objectKey = segment.kind === "audio" ? segment.objectKey : null;
  const gapReason = segment.kind === "gap" ? segment.reason : null;
  if (
    objectKey !== null &&
    !objectKey.startsWith(
      `${lease.orgId}/${meetingId}/${generation}/${channel}/`
    )
  ) {
    throw new Error("Recording key outside the owned channel");
  }
  return await prisma.$transaction(async (tx) => {
    const rows =
      await tx.$queryRaw`SELECT 1 FROM meeting_runtimes r WHERE ${owned(lease)}
 AND state IN ('LIVE','DRAINING') AND (r."deleteBy" IS NULL OR r."deleteBy">clock_timestamp()+interval '5 minutes') FOR UPDATE`;
    if (!(Array.isArray(rows) && rows.length)) {
      return false;
    }
    // The runtime lock serializes writers. Every segment has positive length,
    // so only a retry or an invalid offset requires a second lookup.
    const next = await nextOffset(tx, meetingId, channel);
    if (next !== offsetSamples) {
      const prior = await tx.recordingSegment.findUnique({
        where: {
          meetingId_channel_offsetSamples: {
            meetingId,
            channel,
            offsetSamples,
          },
        },
      });
      if (!prior) {
        throw new Error("Missing or overlapping recording samples");
      }
      return (
        prior.generation === generation &&
        prior.objectKey === objectKey &&
        prior.gapReason === gapReason &&
        prior.lengthSamples === lengthSamples
      );
    }
    await tx.recordingSegment.create({
      data: {
        meetingId,
        generation,
        channel,
        offsetSamples,
        lengthSamples,
        objectKey,
        gapReason,
      },
    });
    return true;
  });
}

export async function sealMeeting(
  lease: Lease,
  manifest: {
    version: 1;
    finalSamples: [number, number];
    commitments?: unknown[];
    revisions?: unknown[];
  }
) {
  if (
    manifest.version !== 1 ||
    manifest.finalSamples.length !== 2 ||
    manifest.finalSamples.some((n) => !Number.isSafeInteger(n) || n < 0)
  ) {
    throw new Error("Invalid recording manifest");
  }
  return await prisma.$transaction(async (tx) => {
    const [sealed] = await tx.$queryRaw<
      { revision: number; endedAt: Date; expired: boolean }[]
    >`
 UPDATE meeting_runtimes r SET state='SEALED',owner=NULL,"leaseUntil"=NULL,
 manifest=${JSON.stringify(manifest)}::jsonb WHERE ${owned(lease)} AND state='DRAINING'
 RETURNING revision,"endedAt", "deleteBy"<=clock_timestamp()+interval '5 minutes' AS expired`;
    if (!sealed) {
      return false;
    }
    const { meetingId } = lease;
    for (const [channel, expected] of manifest.finalSamples.entries()) {
      const end = await nextOffset(tx, meetingId, channel);
      if (end !== BigInt(expected)) {
        throw new Error("Manifest does not cover recorded samples");
      }
    }
    const { revision, endedAt } = sealed;
    await tx.meeting.update({
      where: { id: meetingId, status: "LIVE" },
      data: { status: "ENDED", endedAt },
    });
    if (sealed.expired) {
      await tx.meetingRuntime.update({
        where: { meetingId },
        data: { state: "PROCESSING" },
      });
      await tx.meetingRuntime.update({
        where: { meetingId },
        data: { state: "FAILED" },
      });
      return true;
    }
    const stages = ["TRANSCRIBE_MIC", "TRANSCRIBE_SYSTEM"] as const;
    for (const stage of stages) {
      await tx.meetingStage.create({
        data: {
          meetingId,
          revision,
          stage,
          dispatch: { create: {} },
        },
      });
    }
    return true;
  });
}

interface TranscriptRevision {
  channel: number;
  lengthSamples: number;
  offsetSamples: number;
  revision: number;
  sessionId: string;
  speaker: Prisma.InputJsonObject;
  text: string;
  turnId: string;
}

// Serialize with takeover and seal. A retried revision must match every field.
export function recordTurn(
  lease: Lease,
  turn: TranscriptRevision,
  trackAnalysis = false
) {
  const { sessionId, ...values } = turn;
  const data = {
    ...values,
    meetingId: lease.meetingId,
    offsetSamples: BigInt(values.offsetSamples),
  };
  return prisma.$transaction(async (tx) => {
    const locked =
      await tx.$queryRaw`SELECT 1 FROM meeting_runtimes r WHERE ${owned(lease)}
 AND "sessionId"=${sessionId} AND state IN ('LIVE','DRAINING') FOR UPDATE`;
    if (!(Array.isArray(locked) && locked.length)) {
      throw new Error("Transcript lease lost");
    }
    const key = { meetingId: data.meetingId, turnId: data.turnId };
    const latest = await tx.canonicalTurn.findFirst({
      where: key,
      orderBy: { revision: "desc" },
      select: { revision: true },
    });
    if ((latest?.revision ?? 0) >= values.revision) {
      const existing = await tx.canonicalTurn.count({
        where: { ...data, speaker: { equals: data.speaker } },
      });
      if (!existing) {
        throw new Error("Conflicting transcript revision");
      }
      return;
    }
    if (values.revision !== (latest?.revision ?? 0) + 1) {
      throw new Error("Transcript revision gap");
    }
    const analysis =
      trackAnalysis && turn.revision === 1
        ? { version: 1, state: "pending", attempt: 0 }
        : undefined;
    await tx.canonicalTurn.create({ data: { ...data, analysis } });
    if (latest) {
      // Touch the job row in the same transaction. A racing checkpoint
      // UPDATE must recheck this version even if its statement began first.
      await tx.$executeRaw`UPDATE canonical_turns t SET analysis =
        t.analysis || jsonb_build_object('sourceRevision', ${turn.revision}::int)
        || CASE WHEN t.analysis->>'state' IN ('complete','filtered','recovered')
          AND (p.text <> ${turn.text} OR p.channel <> ${turn.channel}
            OR p."offsetSamples" <> ${data.offsetSamples} OR p."lengthSamples" <> ${turn.lengthSamples})
          THEN '{"state":"deferred","reason":"revised_source"}'::jsonb
          ELSE '{}'::jsonb END
        FROM canonical_turns p
        WHERE t."meetingId"=${lease.meetingId} AND t."turnId"=${turn.turnId}
          AND t.revision=1 AND t.analysis IS NOT NULL
          AND p."meetingId"=t."meetingId" AND p."turnId"=t."turnId"
          AND p.revision=${latest.revision}`;
    }
  });
}

export interface TurnCheckpoint {
  attempt: number;
  outcome?: Prisma.InputJsonObject;
  reason?: string;
  retryClaims?: {
    claimIndex: number;
    category: string;
    targetUserId?: string;
  }[];
  state: "deferred" | "filtered" | "complete" | "recovered" | "unresolved";
}

// Decisions and speaker signals settle independently on the same turn.
// The update keeps the current signal map even when a decision arrives late.
const preserveSignals = Prisma.sql`CASE WHEN t.analysis ? 'signals'
  THEN jsonb_build_object('signals',t.analysis->'signals') ELSE '{}'::jsonb END`;

export async function saveSpeakerSignal(
  lease: Lease,
  sessionId: string,
  turnId: string,
  id: string,
  signal: {
    category: string;
    key: string;
    targetUserId?: string;
    delivered: boolean;
  }
) {
  if (!(id && signal.key.startsWith(`${sessionId}:${signal.category}:`))) {
    return false;
  }
  const value = JSON.stringify(signal);
  const pending = JSON.stringify({ ...signal, delivered: false });
  // Require a pending entry for this exact audience before acknowledging.
  // Retrying a write can never undo an earlier receipt.
  const changed = await prisma.$executeRaw`WITH current_owner AS (
    SELECT r."meetingId" FROM meeting_runtimes r WHERE ${owned(lease)}
      AND r."sessionId"=${sessionId} AND r.state IN ('LIVE','DRAINING') FOR SHARE
  )
  UPDATE canonical_turns t SET analysis=jsonb_set(t.analysis,'{signals}',
    COALESCE(t.analysis->'signals','{}'::jsonb) || jsonb_build_object(${id}::text,${value}::jsonb))
  FROM current_owner r WHERE t."meetingId"=r."meetingId"
    AND t."turnId"=${turnId} AND t.revision=1 AND t.analysis IS NOT NULL
    AND ((NOT ${signal.delivered} AND t.analysis->'signals'->${id}::text IS NULL)
      OR t.analysis->'signals'->${id}::text IN (${pending}::jsonb,${value}::jsonb))`;
  return changed === 1;
}

export interface SummaryScope extends Scope {
  clientId: string;
  revision: number;
  sessionId: string;
}

// After sealing, only the unfinished summary of this exact revision can
// settle unfinished work. Only exhausted live retries get one extra attempt.
export async function saveReviewAnalysis(
  scope: SummaryScope,
  turnId: string,
  expectedAttempt: number,
  checkpoint: TurnCheckpoint,
  reviewClaim?: string
) {
  const reserving = checkpoint.reason === "sealed_interrupted";
  const finishing = reviewClaim !== undefined && !reserving;
  if (
    (reserving && !(reviewClaim && checkpoint.state === "unresolved")) ||
    (reviewClaim !== undefined &&
      (!reviewClaim ||
        checkpoint.attempt !== Math.max(1, expectedAttempt) + 1)) ||
    (checkpoint.state !== "recovered" && checkpoint.state !== "unresolved") ||
    !Number.isSafeInteger(expectedAttempt) ||
    expectedAttempt < 0 ||
    !Number.isSafeInteger(checkpoint.attempt) ||
    checkpoint.attempt <= expectedAttempt ||
    checkpoint.reason === "retry_limit"
  ) {
    throw new Error("Invalid review checkpoint");
  }
  const snapshot = JSON.stringify({
    ...checkpoint,
    version: 1,
    reviewClaim: reserving ? reviewClaim : undefined,
    reviewFrom: reserving ? expectedAttempt : undefined,
  });
  // A concurrent summary of the same revision cannot finish this worker's
  // claim. The token exists only on the interrupted marker.
  const changed = await prisma.$executeRaw`WITH active AS (
    SELECT r."meetingId" FROM meeting_runtimes r
      JOIN meeting_stages s ON s."meetingId"=r."meetingId" AND s.revision=r.revision
      JOIN meetings m ON m.id=r."meetingId"
    WHERE ${scoped(scope)} AND m."clientId"=${scope.clientId}
      AND r."sessionId"=${scope.sessionId} AND r.state='PROCESSING'
      AND r.revision=${scope.revision} AND s.stage='SUMMARY'
      AND s.result IS NULL AND s."finishedAt" IS NULL FOR SHARE OF r,s
  )
  UPDATE canonical_turns t SET analysis=(${snapshot}::jsonb - 'signals') || ${preserveSignals}
  FROM active r WHERE t."meetingId"=r."meetingId"
    AND t."turnId"=${turnId} AND t.revision=1
    AND (
      (${finishing} AND t.analysis->>'state'='unresolved'
        AND t.analysis->>'reason'='sealed_interrupted'
        AND t.analysis->>'reviewClaim'=${reviewClaim ?? null}
        AND (t.analysis->>'reviewFrom')::integer=${expectedAttempt}
        AND (t.analysis->>'attempt')::integer=${checkpoint.attempt})
      OR (NOT ${finishing} AND ((t.analysis - 'signals')=(${snapshot}::jsonb - 'signals') OR (
        (t.analysis->>'state' IN ('pending','deferred')
          OR (t.analysis->>'state' = 'unresolved' AND t.analysis->>'reason' = 'retry_limit'
              AND ${checkpoint.attempt} = ${expectedAttempt + 1}))
        AND (t.analysis->>'attempt')::integer = ${expectedAttempt}
      )))
    )`;
  return changed === 1;
}

// The job and its receipts belong to revision one. A later echo or
// reassignment can revoke that identity but can never grant a new one.
// Compare every revision so reverting a reassignment cannot restore access.
export const analysisSource = Prisma.sql`CROSS JOIN LATERAL (
  SELECT COALESCE(MAX(v.revision),1) AS "sourceRevision",
    COALESCE(bool_or(
      v.channel <> t.channel OR v.text <> t.text OR
      v."offsetSamples" <> t."offsetSamples" OR v."lengthSamples" <> t."lengthSamples" OR
      (v.speaker - 'name') IS DISTINCT FROM (t.speaker - 'name') OR
      (t.speaker->>'type'='EXTERNAL' AND v.speaker->'name' IS DISTINCT FROM t.speaker->'name')
    ),false) AS "sourceRevoked"
  FROM canonical_turns v WHERE v."meetingId"=t."meetingId"
    AND v."turnId"=t."turnId" AND v.revision>1
) src`;

interface AnalysisRow {
  analysis: Prisma.JsonValue;
  channel: number;
  lengthSamples: number;
  offsetSamples: bigint;
  sourceRevision?: number;
  sourceRevoked?: boolean;
  sourceTextChanged?: boolean;
  sourceTimestamp?: Prisma.JsonValue;
  speaker: Prisma.JsonValue;
  text: string;
  turnId: string;
}

function analysisPage(
  db: Prisma.TransactionClient,
  filter: Prisma.Sql,
  after?: string
) {
  const cursor =
    after === undefined ? Prisma.empty : Prisma.sql`AND t."turnId">${after}`;
  return db.$queryRaw<
    AnalysisRow[]
  >`SELECT t."turnId", v.channel, v."offsetSamples",
    v."lengthSamples", v.text, t.speaker, t.analysis, src.*,
    v.text <> t.text AS "sourceTextChanged",
    v.speaker->'speechTimestamp' AS "sourceTimestamp"
    FROM canonical_turns t ${analysisSource}
    JOIN canonical_turns v ON v."meetingId"=t."meetingId"
      AND v."turnId"=t."turnId" AND v.revision=src."sourceRevision"
    WHERE t.revision=1 AND t.analysis IS NOT NULL AND ${filter}
    ${cursor} ORDER BY t."turnId" ASC LIMIT 128`;
}

export function readReviewAnalysis(scope: SummaryScope, after?: string) {
  return analysisPage(
    prisma,
    Prisma.sql`t."meetingId"=${scope.meetingId} AND EXISTS (
    SELECT 1 FROM meeting_runtimes r
    JOIN meetings m ON m.id=r."meetingId"
    JOIN meeting_stages s ON s."meetingId"=r."meetingId" AND s.revision=r.revision
    WHERE ${scoped(scope)} AND m."clientId"=${scope.clientId}
      AND r."sessionId"=${scope.sessionId} AND r.revision=${scope.revision}
      AND r.state='PROCESSING' AND s.stage='SUMMARY'
      AND s."finishedAt" IS NULL AND s.result IS NULL
  )`,
    after
  );
}

// Serialize with owner handoff and seal. The original speech owns the job,
// even if diarization later appends a corrected speaker revision.
export async function saveTurnAnalysis(
  lease: Lease,
  sessionId: string,
  turnId: string,
  checkpoint: TurnCheckpoint,
  sourceRevision = 1
): Promise<boolean> {
  if (!Number.isSafeInteger(sourceRevision) || sourceRevision < 1) {
    return false;
  }
  if (!Number.isSafeInteger(checkpoint.attempt) || checkpoint.attempt < 1) {
    throw new Error("Invalid analysis attempt");
  }
  // Reserve before inference. Only its recovery result can finish that attempt.
  const settleReservation =
    checkpoint.state === "recovered" ||
    checkpoint.state === "unresolved" ||
    (checkpoint.state === "deferred" &&
      (checkpoint.reason === "delivery" || checkpoint.reason === "withdrawal"));
  const snapshot = JSON.stringify({
    ...checkpoint,
    version: 1,
    sourceRevision: sourceRevision === 1 ? undefined : sourceRevision,
  });
  const changed = await prisma.$executeRaw`WITH current_owner AS (
    SELECT r."meetingId" FROM meeting_runtimes r WHERE ${owned(lease)}
      AND r."sessionId"=${sessionId} AND r.state IN ('LIVE','DRAINING') FOR SHARE
  )
  UPDATE canonical_turns t SET analysis=(${snapshot}::jsonb - 'signals') || ${preserveSignals}
  FROM current_owner r WHERE t."meetingId"=r."meetingId"
    AND t."turnId"=${turnId} AND t.revision=1
    AND COALESCE((t.analysis->>'sourceRevision')::int,
      (SELECT MAX(v.revision) FROM canonical_turns v
        WHERE v."meetingId"=t."meetingId" AND v."turnId"=t."turnId"))=${sourceRevision}
    AND ((t.analysis - 'signals')=(${snapshot}::jsonb - 'signals') OR (
      t.analysis->>'state' IN ('pending','deferred')
      AND ((t.analysis->>'attempt')::integer < ${checkpoint.attempt}
        OR (${settleReservation} AND t.analysis->>'state'='deferred'
          AND (t.analysis->>'reason'='recovering'
            OR (t.analysis->>'reason'='revised_source'
              AND ${checkpoint.state === "unresolved" && checkpoint.reason === "retry_limit"}))
          AND (t.analysis->>'attempt')::integer = ${checkpoint.attempt}))
    ))`;
  return changed === 1;
}

export function readTurnAnalysis(
  lease: Lease,
  sessionId: string,
  after?: string,
  pendingOnly = false,
  turnId?: string
) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<
      Array<{ meetingId: string }>
    >`SELECT r."meetingId"
      FROM meeting_runtimes r WHERE ${owned(lease)}
      AND r."sessionId"=${sessionId} AND r.state IN ('LIVE','DRAINING') FOR SHARE`;
    if (!locked.length) {
      throw new Error("Analysis lease lost");
    }
    const pending = pendingOnly
      ? Prisma.sql`AND t.analysis->>'state' IN ('pending','deferred')`
      : Prisma.empty;
    const target =
      turnId === undefined
        ? Prisma.empty
        : Prisma.sql`AND t."turnId"=${turnId}`;
    return analysisPage(
      tx,
      Prisma.sql`t."meetingId"=${lease.meetingId} ${pending} ${target}`,
      after
    );
  });
}

// Imported transcripts have no recording and no socket ticket. Only ended
// meetings with a stored transcript can bypass live ownership.
export function importTranscriptRuntime(scope: Scope) {
  const { meetingId } = scope;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO meeting_runtimes ("meetingId","sessionId")
     SELECT m.id,gen_random_uuid()::text FROM meetings m JOIN clients c ON c.id=m."clientId"
     JOIN transcripts t ON t."meetingId"=m.id
     WHERE m.id=${meetingId} AND c."orgId"=${scope.orgId} AND m.status='ENDED'
     ON CONFLICT DO NOTHING`;
    await tx.$executeRaw`UPDATE meeting_runtimes r SET state='PROCESSING',
      "endedAt"=statement_timestamp(),"deleteBy"=statement_timestamp()+interval '3 hours',
      manifest='{"source":"import","commitments":[]}'::jsonb
      WHERE ${scoped(scope)} AND state='CREATED'`;
    return tx.meetingRuntime.findFirstOrThrow({
      where: { meetingId, meeting: { client: { orgId: scope.orgId } } },
      select: { sessionId: true },
    });
  });
}
