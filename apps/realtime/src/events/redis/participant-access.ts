import { incrementCounter } from "@larity/stt/metrics";
import {
  getAllSessionIds,
  getConnection,
  getSession,
} from "../../sessions/session";
import { audience, type ReadAudience } from "./alert-audience";

const closed = Symbol("closed");
const disconnected = Symbol("disconnected");

// Local STT keeps running during a Redis outage. Do not release new output
// until a new check covers any removal missed during the disconnect.
export function pauseParticipants() {
  for (const id of getAllSessionIds()) {
    for (const { socket, role } of getSession(id)?.connections.values() ?? []) {
      if (role === "participant" && socket.data.membershipCheck !== closed) {
        socket.data.membershipCheck = disconnected;
      }
    }
  }
}

export function refreshParticipants(load?: ReadAudience) {
  return Promise.all(
    getAllSessionIds().map((id) => verify(id, undefined, load))
  );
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
  const targets = Array.from(session.connections.values()).filter(
    (c) =>
      c.role === "participant" &&
      (!userId || c.userId === userId) &&
      c.socket.data.membershipCheck !== closed
  );
  if (!targets.length) {
    return;
  }
  const check = Symbol("participant access");
  for (const { socket } of targets) {
    socket.data.membershipCheck = check;
  }
  const grants = await audience(session, sessionId, load);
  for (const connection of targets) {
    const { socket } = connection;
    if (
      getConnection(sessionId, connection.userId) !== connection ||
      socket.data.membershipCheck !== check
    ) {
      continue;
    }
    const grant = grants?.get(connection.userId);
    if (grant?.role === "PARTICIPANT" && grant.orgId === socket.data.orgId) {
      socket.data.membershipCheck = undefined;
      continue;
    }
    socket.data.membershipCheck = closed;
    incrementCounter("realtime.participant_access_closed_total");
    try {
      socket.close(
        grants ? 1008 : 1013,
        grants ? "Meeting access revoked" : "Cannot verify meeting access"
      );
    } catch {
      // The socket may already be closing. Keep it blocked until onClose.
    }
  }
}
