import { incrementCounter } from "@larity/stt/metrics";
import { createRealtimeLogger } from "../../logger";
import { getConnection, getSession } from "../../sessions/session";
import { sendSocketMessage } from "../../transport/outbound";
import type { SessionEntry } from "../../transport/types";
import { batchRosters } from "./read-rosters";

const log = createRealtimeLogger("alert-audience");
export interface Viewer {
  orgId: string;
  role: "HOST" | "PARTICIPANT";
  userId: string;
}
type Audience = Map<string, Viewer>;
export type ReadAudience = (sessionId: string) => Promise<Viewer[]>;

// Recheck the same role and organization used for socket admission, including
// the drain window when the final warnings may still be in flight.
const readAudience = batchRosters();

// Keep only one outstanding lookup per room, even if the database stops
// responding. A late grant must never release a stale warning.
const audienceTimeoutMs = 500;
type Batch = Promise<Audience | undefined>;
interface Room {
  running?: Batch;
  stalled?: boolean;
  waiting?: Batch;
}
const rooms = new WeakMap<SessionEntry, Room>();

async function readBatch(room: Room, sessionId: string, load: ReadAudience) {
  if (room.stalled) {
    incrementCounter("realtime.alert_membership_unavailable_total");
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const request = Promise.resolve(load(sessionId)).finally(() => {
      room.stalled = false;
    });
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        room.stalled = true;
        reject(new Error("Alert authorization timed out"));
      }, audienceTimeoutMs);
    });
    const viewers = await Promise.race([request, deadline]);
    return new Map(viewers.map((v) => [v.userId, v]));
  } catch (error) {
    incrementCounter("realtime.alert_membership_unavailable_total");
    log.error({ sessionId, err: error }, "Cannot verify alert audience");
    return;
  } finally {
    clearTimeout(timer);
  }
}

// Share one query across a burst. Events arriving after the query starts
// queue a fresh read to avoid inheriting an earlier authorization.
export function audience(
  session: SessionEntry,
  sessionId: string,
  load: ReadAudience = readAudience
) {
  const room: Room = rooms.get(session) ?? {};
  if (room.waiting) {
    return room.waiting;
  }
  rooms.set(session, room);
  const prior = room.running ?? Promise.resolve();
  const next = prior.then(async () => {
    room.waiting = undefined;
    const grants = await readBatch(room, sessionId, load);
    if (!room.waiting) {
      room.running = undefined;
    }
    return grants;
  });
  room.waiting = next;
  room.running = next;
  return next;
}

export async function forwardAlert(
  sessionId: string,
  recipient: string | undefined,
  message: string,
  load = readAudience
) {
  const session = getSession(sessionId);
  if (!session) {
    return;
  }
  const targets = Array.from(session.connections.values()).filter(
    (c) => !recipient || c.userId === recipient
  );
  if (!targets.length) {
    return;
  }
  const grants = await audience(session, sessionId, load);
  if (!grants) {
    incrementCounter("realtime.alert_displays_withheld_total", targets.length);
    return;
  }
  for (const connection of targets) {
    const { role, socket, userId } = connection;
    if (getConnection(sessionId, userId) !== connection) {
      continue;
    }
    const grant = grants.get(userId);
    if (
      !grant ||
      grant.orgId !== socket.data.orgId ||
      grant.role !== (role === "host" ? "HOST" : "PARTICIPANT")
    ) {
      incrementCounter("realtime.alert_membership_denied_total");
      continue;
    }
    sendSocketMessage(socket, message, "other");
  }
}
