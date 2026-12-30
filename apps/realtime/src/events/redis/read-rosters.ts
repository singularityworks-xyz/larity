import { prisma } from "@larity/db/client";
import { incrementCounter, recordHistogram } from "@larity/stt/metrics";
import type { ReadAudience, Viewer } from "./alert-audience";

export interface Roster {
  alertsStopped?: boolean;
  orgId: string;
  roles: Partial<Record<string, Viewer["role"]>>;
  sessionId: string;
  speakerMappings?: Viewer["speakerMappings"];
}
type ReadRosters = (sessions: string[], liveOnly: boolean) => Promise<Roster[]>;

// Scope the read to locally connected rooms. A participant can still be
// waiting for meeting_processed after recording ends.
export const readRosters: ReadRosters = (
  sessions,
  liveOnly
) => prisma.$queryRaw<Roster[]>`
  SELECT r."sessionId", c."orgId", jsonb_object_agg(u.id, p.role::text) AS roles,
    bool_or(r."alertsStopped") AS "alertsStopped",
    CASE WHEN ${liveOnly} THEN m."speakerMappings" END AS "speakerMappings"
  FROM meeting_runtimes r
  JOIN meetings m ON m.id=r."meetingId"
  JOIN clients c ON c.id=m."clientId"
  JOIN meeting_participants p ON p."meetingId"=m.id
  JOIN users u ON u.id=p."userId" AND u."orgId"=c."orgId"
  WHERE r."sessionId" IN (SELECT jsonb_array_elements_text(${JSON.stringify(sessions)}::jsonb))
    AND (${!liveOnly} OR r.state IN ('LIVE','DRAINING'))
    AND p.role IN ('HOST','PARTICIPANT')
  GROUP BY r."sessionId", c."orgId", m.id`;

// Redis delivers warnings from many meetings together. Batch only until
// dispatch so no later alert receives an earlier authorization decision.
export function batchRosters(load: ReadRosters = readRosters): ReadAudience {
  // Recording bursts can occupy eight connections in the ten-slot pool.
  // Keep one pending batch across event-loop turns while both reads are busy.
  let running = 0;
  let resume: (() => void) | undefined;
  let pending:
    | { ids: Set<string>; result: Promise<Map<string, Roster>> }
    | undefined;
  return async (id) => {
    if (!pending) {
      const ids = new Set<string>();
      const queued = performance.now();
      const ready = new Promise<void>((resolve) => {
        if (running < 2) {
          setImmediate(resolve);
          return;
        }
        // Never let two stuck queries monopolize authorization. Spend at most
        // 50 ms of the existing 500 ms deadline collecting a waiting batch.
        const timer = setTimeout(() => {
          resume = undefined;
          resolve();
        }, 50);
        resume = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      const result = ready.then(async () => {
        pending = undefined;
        running++;
        const start = performance.now();
        recordHistogram("realtime.roster_wait_ms", start - queued);
        incrementCounter("realtime.roster_sessions_total", ids.size);
        incrementCounter("realtime.roster_queries_total");
        try {
          const rows = await load([...ids], true);
          return new Map(rows.map((row) => [row.sessionId, row]));
        } finally {
          recordHistogram("realtime.roster_sql_ms", performance.now() - start);
          running--;
          resume?.();
          resume = undefined;
        }
      });
      pending = { ids, result };
    }
    pending.ids.add(id);
    const row = (await pending.result).get(id);
    if (!row) {
      return [];
    }
    return Object.entries(row.roles).flatMap(([userId, role]) =>
      role
        ? [
            {
              alertsStopped: row.alertsStopped,
              orgId: row.orgId,
              role,
              userId,
              speakerMappings: row.speakerMappings,
            },
          ]
        : []
    );
  };
}
