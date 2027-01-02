import { incrementCounter, recordHistogram } from "@larity/stt/metrics";
import {
  getAllSessionIds,
  getSession,
  staleSweep,
} from "../../sessions/session";
import type { SessionConnection } from "../../transport/types";
import { disconnected, enforceGrant } from "./participant-access";
import { type Roster, readRosters } from "./read-rosters";

type Load = (sessions: string[]) => Promise<Roster[]>;
const members: Load = (sessions) => readRosters(sessions, false);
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
      if (!check || check === staleSweep || check === disconnected) {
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

function apply(rooms: ReturnType<typeof snapshot>, rows?: Roster[]) {
  const failure = Symbol("failed sweep");
  const allowed = new Map(rows?.map((row) => [row.sessionId, row]));
  for (const [id, targets] of rooms) {
    const room = allowed.get(id);
    for (const { connection, check, lastCheck } of targets) {
      const current = connection.socket.data.membershipCheck;
      // An alert can resume output while this query runs. Its success must
      // not hide a revocation unless a later membership check superseded us.
      const resumed = check === staleSweep && !current;
      if (
        connection.lastCheck !== lastCheck ||
        (current !== check && !resumed)
      ) {
        continue;
      }
      if (!rows) {
        if (check !== disconnected) {
          connection.lastCheck = failure;
          connection.socket.data.membershipCheck = staleSweep;
        }
        continue;
      }
      const userId = connection.userId;
      const role = room?.roles[userId];
      enforceGrant(
        connection,
        current,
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
      incrementCounter("realtime.membership_sweep_unavailable_total");
      incrementCounter("realtime.membership_sweep_busy_total");
      apply(rooms);
      return;
    }
    busy = true;
    const started = performance.now();
    const expires = started + timeoutMs;
    const timeout = new Error("Membership check timed out");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = Promise.resolve()
        .then(() => load([...rooms.keys()]))
        .finally(() => {
          busy = false;
        });
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeout), timeoutMs);
      });
      const rows = await Promise.race([request, deadline]);
      if (performance.now() >= expires) {
        throw timeout;
      }
      apply(rooms, rows);
    } catch (error) {
      incrementCounter("realtime.membership_sweep_unavailable_total");
      incrementCounter(
        error === timeout
          ? "realtime.membership_sweep_timeout_total"
          : "realtime.membership_sweep_error_total"
      );
      apply(rooms);
    } finally {
      clearTimeout(timer);
      recordHistogram(
        "realtime.membership_sweep_ms",
        performance.now() - started
      );
    }
  };
}
