import {
  type SpeakerIdentity,
  speakerStillAssigned,
} from "@larity/contracts/speakers";
import { redis, TTL } from "@larity/db/redis";
import { incrementCounter } from "@larity/stt/metrics";
import { createRealtimeLogger } from "../../logger";
import { getConnection, getSession, staleSweep } from "../../sessions/session";
import { type AlertMessage, offerAlert } from "../../transport/alert-receipts";
import { sendSocketMessage } from "../../transport/outbound";
import type { SessionConnection, SessionEntry } from "../../transport/types";
import {
  type ActiveAlertJournal,
  activeAlertJournal,
  activeAlertsFor,
} from "./active-alerts";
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
  spilled?: boolean;
  stalled?: boolean;
  untracked?: boolean;
  voiceRevisions?: ReadonlyMap<number, symbol>;
  waiting?: Batch;
  withdrawals?: Map<string, { id: string; recipient?: string }>;
}
const rooms = new WeakMap<SessionEntry, Room>();
const withdrawalLimit = 256;
const receiptLimit = 256;

export interface ReceiptOverflow {
  read(key: string): Promise<string[]>;
  write(key: string, missing: readonly string[]): Promise<void>;
}

async function overflowRequest<T>(run: () => Promise<T>) {
  if (redis.status !== "ready") {
    throw new Error("Receipt spill storage is unavailable");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Receipt spill timed out")),
          100
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const defaultOverflow: ReceiptOverflow = {
  async read(key) {
    const saved = await overflowRequest(() => redis.get(key));
    const ids: unknown = saved ? JSON.parse(saved) : [];
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
      throw new Error("Invalid spilled alert receipts");
    }
    return ids;
  },
  async write(key, missing) {
    if (missing.length) {
      await overflowRequest(() =>
        redis.set(key, JSON.stringify(missing), "EX", TTL.MEETING_SESSION)
      );
    } else {
      await overflowRequest(() => redis.del(key));
    }
  },
};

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

export function reconcileWithdrawals(
  connection: SessionConnection,
  persistedIds?: Iterable<string>
) {
  const { socket, userId } = connection;
  const session = getSession(socket.data.sessionId);
  if (
    !session ||
    session.connections.get(userId) !== connection ||
    socket.data.membershipCheck
  ) {
    return;
  }
  const ids = new Set(persistedIds);
  if (!persistedIds) {
    for (const { id, recipient } of rooms.get(session)?.withdrawals?.values() ??
      []) {
      if (!recipient || recipient === userId) {
        ids.add(id);
      }
    }
  }
  for (const id of ids) {
    sendSocketMessage(
      socket,
      JSON.stringify({ type: "alert_retracted", id }),
      "other"
    );
  }
  return ids;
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

// Read durable withdrawals before replaying warnings. The local log also
// fences a withdrawal published while authorization was being refreshed.
export async function replayActiveAlerts(
  connection: SessionConnection,
  persistedIds: ReadonlySet<string>,
  load: ReadAudience | undefined,
  journal: ActiveAlertJournal
) {
  const { socket, userId } = connection;
  const { sessionId } = socket.data;
  const session = getSession(sessionId);
  if (
    !session ||
    getConnection(sessionId, userId) !== connection ||
    socket.data.membershipCheck
  ) {
    return;
  }
  const entries = activeAlertsFor(
    await journal.read(sessionId),
    userId,
    Date.now()
  ).map((entry) => ({
    entry,
    active: voiceCheck(
      session,
      entry.recipient ? entry.message?.speaker : undefined
    ),
  }));
  if (
    !entries.length ||
    getConnection(sessionId, userId) !== connection ||
    socket.data.membershipCheck
  ) {
    return;
  }
  const { allowed, grants } = await eligible(
    session,
    sessionId,
    [connection],
    load ?? readAudience
  );
  if (!allowed.length || socket.data.membershipCheck) {
    return;
  }
  const grant = grants?.get(userId);
  const withdrawn = rooms.get(session)?.withdrawals;
  for (const { entry, active } of entries) {
    const { message, recipient, expiresAt } = entry;
    if (
      !message ||
      expiresAt <= Date.now() ||
      persistedIds.has(message.id) ||
      withdrawn?.has(JSON.stringify([message.id, recipient])) ||
      !active(allowed).length ||
      (recipient &&
        !speakerStillAssigned(
          grant?.speakerMappings,
          userId,
          message.speaker?.diarizationIndices
        ))
    ) {
      continue;
    }
    const replay = { ...message, replayUntil: expiresAt };
    // Use the ordinary receipt path to deduplicate against an in-flight send.
    offerAlert(connection, replay, 225).catch(() => undefined);
  }
}

function rememberActive(
  sessionId: string,
  recipient: string | undefined,
  message: AlertMessage,
  grants: Audience | undefined,
  journal: ActiveAlertJournal,
  source?: SpeakerIdentity
) {
  if (
    message.type !== "alert" ||
    !grants ||
    [...grants.values()].some((g) => g.alertsStopped)
  ) {
    return;
  }
  const audience = [...grants.values()]
    .filter(
      (grant) =>
        !recipient ||
        (grant.userId === recipient &&
          speakerStillAssigned(
            grant.speakerMappings,
            recipient,
            source?.diarizationIndices
          ))
    )
    .map(({ userId }) => userId);
  journal.write(sessionId, recipient, message, audience);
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
async function deliveryGroup(
  session: SessionEntry,
  sessionId: string,
  key: string,
  overflow: ReceiptOverflow
) {
  const room: Room = rooms.get(session) ?? {};
  rooms.set(session, room);
  room.missing ??= new Map<string, Set<string>>();
  const groups = room.missing;
  let missing = groups.get(key);
  const storageKey = `meeting.alert_receipts.${sessionId}.${key}`;
  let inStorage = false;
  if (!missing) {
    missing = new Set<string>();
    if (room.spilled && !room.untracked) {
      try {
        const saved = await overflow.read(storageKey);
        missing = groups.get(key) ?? new Set(saved);
        inStorage = saved.length > 0;
      } catch {
        room.untracked = true;
      }
    }
    if (!inStorage && groups.size < receiptLimit) {
      groups.set(key, missing);
    }
  }
  const expected = missing;
  return {
    missing: expected,
    applyGrants: (grants?: Audience) => {
      if (!grants) {
        return;
      }
      for (const id of expected) {
        if (!grants.has(id)) {
          expected.delete(id);
        }
      }
      if (room.untracked) {
        for (const id of grants.keys()) {
          expected.add(id);
        }
      }
    },
    settle: async () => {
      if (!expected.size) {
        groups.delete(key);
      }
      if (!inStorage && (!expected.size || groups.has(key))) {
        return;
      }
      room.spilled = true;
      try {
        await overflow.write(storageKey, [...expected]);
      } catch {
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
  source?: SpeakerIdentity,
  overflow = defaultOverflow,
  journal = activeAlertJournal
) {
  const session = getSession(sessionId);
  const targets = session && viewers(session, recipient);
  if (message.type === "alert_retracted") {
    journal.write(sessionId, recipient, message);
    if (session) {
      rememberWithdrawal(session, message.id, recipient);
    }
  }
  if (!(session && targets?.length)) {
    if (message.type === "alert") {
      const grants = session
        ? audience(session, sessionId, load)
        : readBatch({}, sessionId, load);
      grants.then((value) =>
        rememberActive(sessionId, recipient, message, value, journal, source)
      );
    }
    incrementCounter("realtime.alert_no_viewer_total");
    throw new Error("No active alert viewer");
  }
  const active = voiceCheck(session, source);
  const key = JSON.stringify([message.type, message.id, recipient]);
  // Personal delivery always requires its sole addressee to acknowledge.
  const group = recipient
    ? undefined
    : await deliveryGroup(session, sessionId, key, overflow);
  const { allowed, dropped, grants } = await eligible(
    session,
    sessionId,
    targets,
    load,
    source
  );
  rememberActive(sessionId, recipient, message, grants, journal, source);
  group?.applyGrants(grants);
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
  await group?.settle();
  if (!accepted || missing.size) {
    incrementCounter("realtime.alert_receipt_failed_total");
    throw new Error("Incomplete alert delivery");
  }
  return accepted;
}
