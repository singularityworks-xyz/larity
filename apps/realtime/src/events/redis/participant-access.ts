import { incrementCounter } from "@larity/stt/metrics";
import {
  getAllSessionIds,
  getConnection,
  getSession,
} from "../../sessions/session";
import type {
  RealtimeSocket,
  SessionConnection,
  SocketData,
} from "../../transport/types";
import { type ActiveAlertJournal, activeAlertJournal } from "./active-alerts";
import {
  audience,
  type ReadAudience,
  reconcileWithdrawals,
  replayActiveAlerts,
  type Viewer,
} from "./alert-audience";
import { readWithdrawals } from "./read-withdrawals";

const closed = Symbol("closed");
export const disconnected = Symbol("disconnected");
const subscribing = Symbol("subscribing");

// Local STT keeps running during a Redis outage. Do not release new output
// until a new check covers any removal missed during the disconnect.
export function pauseParticipants() {
  for (const id of getAllSessionIds()) {
    for (const { socket } of getSession(id)?.connections.values() ?? []) {
      if (socket.data.membershipCheck !== closed) {
        socket.data.membershipCheck = disconnected;
      }
    }
  }
}

export function refreshParticipants(
  load?: ReadAudience,
  ids = getAllSessionIds()
) {
  return Promise.all(ids.map((id) => verify(id, undefined, load)));
}

export function failedSubscription(id: string) {
  for (const connection of getSession(id)?.connections.values() ?? []) {
    enforceGrant(connection, disconnected, undefined, true);
  }
}

export async function handleMembershipChange(
  channel: string,
  message: string,
  load?: ReadAudience
) {
  let payload: unknown;
  try {
    payload = JSON.parse(message);
  } catch {
    return;
  }
  if (
    !payload ||
    typeof payload !== "object" ||
    Object.keys(payload).length !== 2
  ) {
    return;
  }
  const { userId, sessionId } = payload as Record<string, unknown>;
  if (
    typeof sessionId !== "string" ||
    !sessionId ||
    typeof userId !== "string" ||
    !userId ||
    channel !== `meeting.membership_changed.${sessionId}`
  ) {
    return;
  }
  await verify(sessionId, userId, load);
}

async function verify(sessionId: string, userId?: string, load?: ReadAudience) {
  const session = getSession(sessionId);
  if (!session) {
    return;
  }
  const targets = Array.from(session.connections.values()).filter((c) => {
    const gate = c.socket.data.membershipCheck;
    if (!userId) {
      return gate === disconnected;
    }
    return (
      c.role === "participant" &&
      c.userId === userId &&
      gate !== closed &&
      gate !== disconnected &&
      gate !== subscribing
    );
  });
  if (!targets.length) {
    return;
  }
  const check = Symbol("participant access");
  for (const { socket } of targets) {
    socket.data.membershipCheck = check;
  }
  const grants = await audience(session, sessionId, load);

  for (const connection of targets) {
    enforceGrant(connection, check, grants?.get(connection.userId), !grants);
  }
}

// Never drop the beginning of the recording while a previously admitted
// host is waiting for a fresh roster. A definitive denial stops input too.
export function acceptsInput(data: SocketData) {
  return (
    !data.membershipCheck ||
    (data.role === "host" && data.membershipCheck !== closed)
  );
}

// Take another snapshot after registering and subscribing. A revocation
// between the upgrade check and the socket registration may have no listener.
export async function confirmConnection(
  socket: RealtimeSocket,
  subscribed: Promise<void>,
  load?: ReadAudience,
  timeoutMs = 1000,
  lookupWithdrawals:
    | ((connection: SessionConnection) => Promise<{ id: string }[]>)
    | undefined = load ? undefined : readWithdrawals,
  journal: ActiveAlertJournal = activeAlertJournal
) {
  const { sessionId, userId } = socket.data;
  const session = getSession(sessionId);
  const connection = session?.connections.get(userId);
  if (!session || connection?.socket !== socket) {
    return;
  }
  let check = subscribing;
  socket.data.membershipCheck = check;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Subscription timed out")),
        timeoutMs
      );
    });
    await Promise.race([subscribed, deadline]);
    if (
      getConnection(sessionId, userId) !== connection ||
      socket.data.membershipCheck !== check
    ) {
      return;
    }
    check = Symbol("joining");
    socket.data.membershipCheck = check;
    const grants = await audience(session, sessionId, load);
    enforceGrant(connection, check, grants?.get(userId), !grants);
    if (grants && ![...grants.values()].some((grant) => grant.alertsStopped)) {
      const recent = reconcileWithdrawals(connection);
      if (!socket.data.membershipCheck && lookupWithdrawals) {
        lookupWithdrawals(connection)
          .then(async (rows) => {
            const ids = rows.map(({ id }) => id);
            reconcileWithdrawals(
              connection,
              ids.filter((id) => !recent?.has(id))
            );
            await replayActiveAlerts(
              connection,
              new Set([...ids, ...(recent ?? [])]),
              load,
              journal
            );
          })
          .catch(() =>
            incrementCounter("realtime.alert_reconcile_read_failed_total")
          );
      }
    }
  } catch {
    enforceGrant(connection, check, undefined, true);
  } finally {
    clearTimeout(timer);
  }
}

export function enforceGrant(
  connection: SessionConnection,
  check: symbol | undefined,
  grant: Viewer | undefined,
  unavailable = false
) {
  const { socket, userId, role } = connection;
  if (
    getConnection(socket.data.sessionId, userId) !== connection ||
    socket.data.membershipCheck !== check
  ) {
    return;
  }
  if (
    grant?.role === (role === "host" ? "HOST" : "PARTICIPANT") &&
    grant.orgId === socket.data.orgId
  ) {
    // A regular database check may revoke access during an outage, but
    // only a new Redis subscription can resume the room's output.
    if (check === disconnected) {
      return;
    }
    if (check) {
      connection.lastCheck = check;
    }
    socket.data.membershipCheck = undefined;
    return;
  }
  socket.data.membershipCheck = closed;
  incrementCounter("realtime.participant_access_closed_total");
  try {
    socket.close(
      unavailable ? 1013 : 1008,
      unavailable ? "Cannot verify meeting access" : "Meeting access revoked"
    );
  } catch {
    // The socket may already be closing. Keep it blocked until onClose.
  }
}
