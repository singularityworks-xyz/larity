import { prisma } from "@larity/db/client";
import { incrementCounter } from "@larity/stt/metrics";
import { getAllSessionIds, getSession } from "../../sessions/session";
import type { SessionConnection } from "../../transport/types";
import type { Viewer } from "./alert-audience";
import { disconnected, enforceGrant } from "./participant-access";

interface Member {
  orgId: string;
  roles: Partial<Record<string, Viewer["role"]>>;
  sessionId: string;
}
type Load = (sessions: string[]) => Promise<Member[]>;
const stale = Symbol("roster unavailable");

// Scope the read to locally connected rooms. A participant can still be
// waiting for meeting_processed after recording ends.
const members: Load = (sessions) => prisma.$queryRaw<Member[]>`
  SELECT r."sessionId", c."orgId", jsonb_object_agg(u.id, p.role::text) AS roles
  FROM meeting_runtimes r
  JOIN meetings m ON m.id=r."meetingId"
  JOIN clients c ON c.id=m."clientId"
  JOIN meeting_participants p ON p."meetingId"=m.id
  JOIN users u ON u.id=p."userId" AND u."orgId"=c."orgId"
  WHERE r."sessionId" IN (SELECT jsonb_array_elements_text(${JSON.stringify(sessions)}::jsonb))
    AND p.role IN ('HOST','PARTICIPANT')
  GROUP BY r."sessionId", c."orgId"`;

interface Target {
  check?: symbol;
  connection: SessionConnection;
  lastCheck?: symbol;
}

function snapshot() {
  const rooms = new Map<string, Target[]>();
  for (const id of getAllSessionIds()) {
    const targets: Target[] = [];
    for (const connection of getSession(id)?.connections.values() ?? []) {
      const check = connection.socket.data.membershipCheck;
      if (!check || check === stale || check === disconnected) {
        targets.push({
          connection,
          check,
          lastCheck: connection.lastCheck,
        });
      }
    }
    if (targets.length) {
      rooms.set(id, targets);
    }
  }
  return rooms;
}

function apply(rooms: ReturnType<typeof snapshot>, rows?: Member[]) {
  const allowed = new Map(rows?.map((row) => [row.sessionId, row]));
  for (const [id, targets] of rooms) {
    const room = allowed.get(id);
    for (const { connection, check, lastCheck } of targets) {
      if (
        connection.lastCheck !== lastCheck ||
        connection.socket.data.membershipCheck !== check
      ) {
        continue;
      }
      if (!rows) {
        if (check !== disconnected) {
          connection.socket.data.membershipCheck = stale;
        }
        continue;
      }
      const userId = connection.userId;
      const role = room?.roles[userId];
      enforceGrant(
        connection,
        check,
        room && role ? { role, userId, orgId: room.orgId } : undefined
      );
    }
  }
}

// One read on the existing recovery tick. A stuck query must neither
// multiply nor release stale grants when it eventually returns.
export function createMembershipSweep(load: Load = members, timeoutMs = 500) {
  let busy = false;
  return async function sweep() {
    const rooms = snapshot();
    if (!rooms.size) {
      return;
    }
    if (busy) {
      apply(rooms);
      return;
    }
    busy = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = Promise.resolve()
        .then(() => load([...rooms.keys()]))
        .finally(() => {
          busy = false;
        });
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Membership check timed out")),
          timeoutMs
        );
      });
      apply(rooms, await Promise.race([request, deadline]));
    } catch {
      incrementCounter("realtime.membership_sweep_unavailable_total");
      apply(rooms);
    } finally {
      clearTimeout(timer);
    }
  };
}
