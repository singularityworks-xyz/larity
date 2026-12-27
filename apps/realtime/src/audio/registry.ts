import { prisma } from "@larity/db/client";
import {
  claimMeeting,
  drainMeeting,
  type Lease,
  renewOwnership,
  reservedRemoteSpeakers,
  sealMeeting,
} from "@larity/db/meeting-runtime";
import { createS3Client, getS3Config } from "@larity/infra/s3";
import { sessionManager } from "@larity/stt";
import {
  abandonLiveAnalysis,
  releaseCommitments,
  resumeLiveAnalysis,
} from "meeting-mode";
import { createMembershipSweep } from "../events/redis/membership-sweep";
import { createRealtimeLogger } from "../logger";
import { getSession } from "../sessions/session";
import { openRecording } from "./durable-recording";
import { finalizeSession } from "./finalize";
import { AudioTimeline } from "./timeline";

const log = createRealtimeLogger("recordings");
const owner = crypto.randomUUID();
interface Scope {
  meetingId: string;
  orgId: string;
}
type Recording = Awaited<ReturnType<typeof openRecording>>;
interface Active {
  closing?: Promise<void>;
  committed: [number, number];
  deadline: number;
  destroy: () => void;
  finalize: () => ReturnType<typeof finalizeSession>;
  heartbeat: ReturnType<typeof setInterval>;
  idle: ReturnType<typeof setTimeout>;
  lease: Lease;
  recording: Recording;
  renewing: boolean;
  timeline: AudioTimeline;
}
const active = new Map<string, Active>();
const starting = new Map<string, Promise<boolean>>();

function host(sessionId: string) {
  const session = getSession(sessionId);
  if (session) {
    for (const connection of session.connections.values()) {
      if (connection.role === "host") {
        return connection.socket;
      }
    }
  }
}

function release(id: string, item: Active) {
  if (active.get(id) !== item) {
    return;
  }
  active.delete(id);
  clearInterval(item.heartbeat);
  clearTimeout(item.idle);
  item.destroy();
}

export function lost(id: string, item: Active, error: unknown) {
  if (active.get(id) !== item) {
    return;
  }
  log.error(
    { err: error, sessionId: id },
    "Recording lease or storage unavailable"
  );
  abandonLiveAnalysis(id);
  release(id, item);
  for (const connection of getSession(id)?.connections.values() ?? []) {
    connection.socket.close(1013, "Reconnect to recording owner");
  }
}

export function transcriptLease(id: string) {
  const item = active.get(id);
  if (!item || performance.now() >= item.deadline) {
    throw new Error("No active transcript owner");
  }
  return item.lease;
}

export function getRecording(id: string) {
  const item = active.get(id);
  if (!item || item.closing || performance.now() >= item.deadline) {
    return;
  }
  return item;
}

async function heartbeat(id: string, item: Active) {
  const start = performance.now();
  if (start >= item.deadline) {
    lost(id, item, new Error("Lease expired"));
    return;
  }
  if (item.renewing) {
    return;
  }
  item.renewing = true;
  try {
    const state = await renewOwnership(item.lease);
    if (!state || performance.now() >= item.deadline) {
      throw new Error("Ownership changed");
    }
    item.deadline = start + 14_000;
    if (state === "DRAINING" && !item.closing) {
      host(id)?.close(1000, "Meeting ended");
      await closeRecording(id);
    }
  } catch (error) {
    lost(id, item, error);
  } finally {
    item.renewing = false;
  }
}

async function acquire(id: string, scope: Scope, recovery: boolean) {
  const start = performance.now();
  const lease = await claimMeeting(scope, owner);
  if (!lease) {
    return false;
  }
  const client = createS3Client();
  try {
    const committed: [number, number] = [0, 0];
    const recording = await openRecording(
      lease,
      client,
      getS3Config().bucket,
      (channel, nextSequence) => {
        if (active.get(id)?.lease === lease) {
          committed[channel] = nextSequence;
          host(id)?.send(
            JSON.stringify({ type: "audio_recorded", channel, nextSequence })
          );
        }
      },
      (error) => {
        const current = active.get(id);
        if (current?.lease === lease) {
          lost(id, current, error);
        }
      }
    );
    if (performance.now() - start >= 14_000) {
      throw new Error("Lease expired during initialization");
    }
    committed[0] = recording.cursors[0];
    committed[1] = recording.cursors[1];
    const item: Active = {
      committed,
      finalize: () => finalizeSession(id),
      lease,
      recording,
      timeline: new AudioTimeline(recording.cursors),
      deadline: start + 14_000,
      renewing: false,
      heartbeat: setInterval(() => heartbeat(id, item), 5000),
      idle: setTimeout(() => {
        if (!host(id)) {
          closeRecording(id).catch((error) => lost(id, item, error));
        }
      }, 30_000),
      destroy: () => client.destroy(),
    };
    active.set(id, item);
    if (recovery || lease.generation > 2) {
      try {
        if (!recovery && recording.state !== "DRAINING") {
          sessionManager.reserveRemoteSpeakers(
            id,
            await reservedRemoteSpeakers(lease, id)
          );
        }
        await resumeLiveAnalysis(id);
      } catch (error) {
        lost(id, item, error);
        return false;
      }
      if (active.get(id) !== item) {
        return false;
      }
    }
    if (recovery || recording.state === "DRAINING") {
      await closeRecording(id);
      return false;
    }
    return true;
  } catch (err) {
    client.destroy();
    throw err;
  }
}

export function admitHost(id: string, scope: Scope) {
  const existing = active.get(id);
  if (existing) {
    return Promise.resolve(
      !!getRecording(id) &&
        existing.lease.meetingId === scope.meetingId &&
        existing.lease.orgId === scope.orgId
    );
  }
  const pending = starting.get(id);
  if (pending) {
    return pending;
  }
  const fresh = !sessionManager.hasSession(id);
  if (fresh && !sessionManager.createSession(id)) {
    return Promise.resolve(false);
  }
  const attempt = acquire(id, scope, false)
    .catch((err) => {
      log.error({ err, sessionId: id }, "Recording admission failed");
      return false;
    })
    .then(async (ok) => {
      if (!ok && fresh) {
        await sessionManager.closeSession(id);
      }
      return ok;
    })
    .finally(() => starting.delete(id));
  starting.set(id, attempt);
  return attempt;
}

export function closeRecording(id: string) {
  const item = active.get(id);
  if (!item) {
    return sessionManager.closeSession(id);
  }
  item.closing ??= seal(item)
    .then(() => releaseCommitments(id))
    .finally(() => release(id, item));
  return item.closing;
}
async function seal(item: Active) {
  const { lease, recording } = item;
  if (!(await drainMeeting(lease))) {
    throw new Error("Owner lost before drain");
  }
  const [finalSamples, ledger] = await Promise.all([
    recording.flush(),
    item.finalize(),
  ]);
  if (!(await sealMeeting(lease, { version: 1, finalSamples, ...ledger }))) {
    throw new Error("Owner lost before seal");
  }
}

export async function recover() {
  const abandoned = await prisma.meetingRuntime.findMany({
    where: {
      sessionId: { not: null },
      OR: [
        { state: "DRAINING", leaseUntil: { lte: new Date() } },
        {
          state: "LIVE",
          owner: "awaiting-host",
          leaseUntil: { lte: new Date(Date.now() - 4 * 60 * 60 * 1000) },
        },
        {
          state: "LIVE",
          owner: { not: "awaiting-host" },
          leaseUntil: { lte: new Date(Date.now() - 30_000) },
        },
      ],
    },
    select: {
      meetingId: true,
      sessionId: true,
      meeting: { select: { client: { select: { orgId: true } } } },
    },
    orderBy: { leaseUntil: "asc" },
    take: 20,
  });
  for (const row of abandoned) {
    const id = row.sessionId;
    const orgId = row.meeting.client?.orgId;
    if (!(id && orgId) || active.has(id) || starting.has(id)) {
      continue;
    }
    await acquire(id, { meetingId: row.meetingId, orgId }, true).catch((err) =>
      log.error({ err, sessionId: id }, "Recording recovery failed")
    );
  }
}

export function startRecovery() {
  const verify = createMembershipSweep();
  let checking: Promise<void> | undefined;
  let pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    checking = verify().catch((err) =>
      log.error({ err }, "Membership check failed")
    );
    pending ??= recover()
      .catch((err) => log.error({ err }, "Recovery scan failed"))
      .finally(() => {
        pending = undefined;
      });
  }, 5000);
  return async () => {
    clearInterval(timer);
    await Promise.all([pending, checking]);
    await Promise.allSettled(starting.values());
    await Promise.allSettled(
      Array.from(active, async ([id, item]) => {
        try {
          await (item.closing ?? item.recording.flush());
        } finally {
          release(id, item);
        }
      })
    );
  };
}
