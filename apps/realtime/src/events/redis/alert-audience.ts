import {
  type SpeakerIdentity,
  speakerStillAssigned,
} from "@larity/contracts/speakers";
import { incrementCounter } from "@larity/stt/metrics";
import { createRealtimeLogger } from "../../logger";
import { getConnection, getSession, staleSweep } from "../../sessions/session";
import { type AlertMessage, offerAlert } from "../../transport/alert-receipts";
import { sendSocketMessage } from "../../transport/outbound";
import type { SessionConnection, SessionEntry } from "../../transport/types";
import { batchRosters } from "./read-rosters";

const log = createRealtimeLogger("alert-audience");
export interface Viewer {
  alertsStopped?: boolean;
  orgId: string;
  role: "HOST" | "PARTICIPANT";
  speakerMappings?: Record<string, unknown> | null;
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
  missing?: Map<string, Set<string>>;
  running?: Batch;
  stalled?: boolean;
  untracked?: boolean;
  voiceRevisions?: ReadonlyMap<number, symbol>;
  waiting?: Batch;
  withdrawals?: Map<string, { id: string; recipient?: string }>;
}
const rooms = new WeakMap<SessionEntry, Room>();
const withdrawalLimit = 256;

function rememberWithdrawal(
  session: SessionEntry,
  id: string,
  recipient?: string
) {
  const room = rooms.get(session) ?? {};
  rooms.set(session, room);
  const withdrawals = room.withdrawals ?? new Map();
  room.withdrawals = withdrawals;
  const key = JSON.stringify([id, recipient]);
  withdrawals.delete(key);
  withdrawals.set(key, { id, recipient });
  if (withdrawals.size > withdrawalLimit) {
    const oldest = withdrawals.keys().next().value;
    if (oldest !== undefined) {
      withdrawals.delete(oldest);
    }
  }
}

export function reconcileWithdrawals(connection: SessionConnection) {
  const { socket, userId } = connection;
  const session = getSession(socket.data.sessionId);
  if (
    !session ||
    session.connections.get(userId) !== connection ||
    socket.data.membershipCheck
  ) {
    return;
  }
  for (const { id, recipient } of rooms.get(session)?.withdrawals?.values() ??
    []) {
    if (!recipient || recipient === userId) {
      sendSocketMessage(
        socket,
        JSON.stringify({ type: "alert_retracted", id }),
        "other"
      );
    }
  }
}

// A roster SELECT may have taken its snapshot before a host changed a voice.
// Mark only the edited slots. Snapshots are shared until the next manual edit.
export function invalidateSpeakerGrants(
  sessionId: string,
  speakers: SpeakerIdentity[]
) {
  const session = getSession(sessionId);
  const room = session && rooms.get(session);
  if (!room) {
    return;
  }
  const next = new Map(room.voiceRevisions);
  for (const speaker of speakers) {
    for (const index of speaker.diarizationIndices) {
      next.set(index, Symbol("speaker assignment"));
    }
  }
  room.voiceRevisions = next;
}

function voiceCheck(session: SessionEntry, source?: SpeakerIdentity) {
  const before = rooms.get(session)?.voiceRevisions;
  return (targets: SessionConnection[]) => {
    if (!source) {
      return targets;
    }
    const current = rooms.get(session)?.voiceRevisions;
    if (before === current) {
      return targets;
    }
    const slots = source.diarizationIndices;
    if (
      Array.isArray(slots) &&
      slots.length &&
      slots.every((index) => before?.get(index) === current?.get(index))
    ) {
      return targets;
    }
    incrementCounter("realtime.alert_voice_changed_total");
    return [];
  };
}

async function readBatch(room: Room, sessionId: string, load: ReadAudience) {
  if (room.stalled) {
    incrementCounter("realtime.alert_membership_unavailable_total");
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expires = performance.now() + audienceTimeoutMs;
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
    // A blocked event loop can run a late SQL continuation before its timer.
    if (performance.now() >= expires) {
      throw new Error("Alert authorization timed out");
    }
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

function viewers(session: SessionEntry, recipient?: string) {
  return Array.from(session.connections.values()).filter(
    (c) => !recipient || c.userId === recipient
  );
}

async function eligible(
  session: SessionEntry,
  sessionId: string,
  targets: SessionConnection[],
  load: ReadAudience,
  source?: SpeakerIdentity
) {
  // Capture before scheduling SQL. A later failed sweep must stay blocked
  // even if the connection is otherwise still eligible.
  const paused = targets.map(({ socket, lastCheck }) =>
    socket.data.membershipCheck === staleSweep ? lastCheck : undefined
  );
  const grants = await audience(session, sessionId, load);
  const allowed: SessionConnection[] = [];
  const dropped: SessionConnection[] = [];
  // An incident stop blocks output only. Retain every outstanding receipt
  // obligation and keep the roster valid for membership checks.
  if (grants && [...grants.values()].some((grant) => grant.alertsStopped)) {
    incrementCounter("realtime.alert_incident_withheld_total", targets.length);
    return { allowed, dropped: targets, grants };
  }
  if (!grants) {
    incrementCounter("realtime.alert_displays_withheld_total", targets.length);
    return { allowed, dropped: targets, grants };
  }
  for (const [index, connection] of targets.entries()) {
    const { role, socket, userId } = connection;
    if (getConnection(sessionId, userId) !== connection) {
      dropped.push(connection);
      continue;
    }
    const grant = grants.get(userId);
    if (
      !grant ||
      grant.orgId !== socket.data.orgId ||
      grant.role !== (role === "host" ? "HOST" : "PARTICIPANT") ||
      (source &&
        !speakerStillAssigned(
          grant.speakerMappings,
          grant.userId,
          source.diarizationIndices
        ))
    ) {
      incrementCounter("realtime.alert_membership_denied_total");
      continue;
    }
    if (
      paused[index] &&
      paused[index] === connection.lastCheck &&
      socket.data.membershipCheck === staleSweep
    ) {
      socket.data.membershipCheck = undefined;
    }
    allowed.push(connection);
  }
  return { allowed, dropped, grants };
}

export async function forwardAlert(
  sessionId: string,
  recipient: string | undefined,
  message: string,
  load = readAudience,
  source?: SpeakerIdentity
) {
  const session = getSession(sessionId);
  if (!session) {
    return;
  }
  const targets = viewers(session, recipient);
  if (!targets.length) {
    return;
  }
  const active = voiceCheck(session, source);
  const { allowed } = await eligible(session, sessionId, targets, load, source);
  for (const connection of active(allowed)) {
    if (getConnection(sessionId, connection.userId) === connection) {
      sendSocketMessage(connection.socket, message, "other");
    }
  }
}

async function offer(
  targets: SessionConnection[],
  message: AlertMessage,
  timeoutMs: number,
  missing: Set<string>
) {
  const results = await Promise.all(
    targets.map((c) => offerAlert(c, message, timeoutMs))
  );
  for (const [i, target] of targets.entries()) {
    if (results[i] === "accepted") {
      missing.delete(target.userId);
    }
  }
  return {
    accepted: results.filter((r) => r === "accepted").length,
    retry: targets.filter((_, i) => results[i] === "timeout"),
  };
}

// A later recovery attempt must still account for a viewer who disconnected
// without acknowledging. A roster revocation ends that obligation.
function deliveryGroup(session: SessionEntry, key: string, grants?: Audience) {
  const room = rooms.get(session);
  if (!room) {
    throw new Error("Alert session unavailable");
  }
  room.missing ??= new Map<string, Set<string>>();
  const groups = room.missing;
  let missing = groups.get(key);
  if (!missing) {
    // Continue to send during a prolonged outage. If an earlier failure
    // exceeded our tracking budget we need proof from the full current roster.
    missing = new Set<string>(room.untracked ? grants?.keys() : undefined);
    if (groups.size < 256) {
      groups.set(key, missing);
    }
  } else if (grants) {
    for (const id of missing) {
      if (!grants.has(id)) {
        missing.delete(id);
      }
    }
  }
  return {
    missing,
    settle: () => {
      if (!missing.size) {
        groups.delete(key);
      } else if (!groups.has(key)) {
        room.untracked = true;
      }
    },
  };
}

// A publish only completes after every eligible client has accepted the event.
// Retry a missing receipt once, with a fresh grant for the same connection.
export async function deliverGrouped(
  sessionId: string,
  recipient: string | undefined,
  message: AlertMessage,
  load: ReadAudience = readAudience,
  timeoutMs = 225,
  source?: SpeakerIdentity
) {
  const session = getSession(sessionId);
  const targets = session && viewers(session, recipient);
  if (session && message.type === "alert_retracted") {
    rememberWithdrawal(session, message.id, recipient);
  }
  if (!(session && targets?.length)) {
    incrementCounter("realtime.alert_no_viewer_total");
    throw new Error("No active alert viewer");
  }
  const active = voiceCheck(session, source);
  const { allowed, dropped, grants } = await eligible(
    session,
    sessionId,
    targets,
    load,
    source
  );
  const key = JSON.stringify([message.type, message.id, recipient]);
  // A personal route always requires its sole addressee to acknowledge.
  const group = recipient ? undefined : deliveryGroup(session, key, grants);
  const missing = group?.missing ?? new Set<string>();
  for (const target of [...allowed, ...dropped]) {
    missing.add(target.userId);
  }
  const first = await offer(active(allowed), message, timeoutMs, missing);
  let accepted = first.accepted;
  if (first.retry.length) {
    const fresh = await eligible(session, sessionId, first.retry, load, source);
    accepted += (
      await offer(active(fresh.allowed), message, timeoutMs, missing)
    ).accepted;
  }
  group?.settle();
  if (!accepted || missing.size) {
    incrementCounter("realtime.alert_receipt_failed_total");
    throw new Error("Incomplete alert delivery");
  }
  return accepted;
}
