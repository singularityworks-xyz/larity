import { prisma } from "@larity/db/client";
import {
  claimMeeting,
  currentAlertContract,
  drainMeeting,
  type Lease,
  renewOwnership,
  reservedRemoteSpeakers,
  sealMeeting,
} from "@larity/db/meeting-runtime";
import { createS3Client, getS3Config } from "@larity/infra/s3";
import { sessionManager } from "@larity/stt";
import { recordHistogram } from "@larity/stt/metrics";
import {
  abandonLiveAnalysis,
  releaseCommitments,
  resumeLiveAnalysis,
} from "meeting-mode";
import { createMembershipSweep } from "../events/redis/membership-sweep";
import { createRealtimeLogger } from "../logger";
import { broadcast, getSession } from "../sessions/session";
import { openRecording } from "./durable-recording";
import { finalizeSession } from "./finalize";
import { refreshSessionCache } from "./session-cache";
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
  nextRefresh: number;
  ready: boolean;
  recording: Recording;
  renewing: boolean;
  timeline: AudioTimeline;
}
const active = new Map<string, Active>();
let stopping = false;
const starting = new Map<
  string,
  { promise: Promise<boolean>; drain: boolean }
>();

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

// Fence new frames on a storage failure, but preserve the other channel's
// last durable write. A concurrent leave joins this failure instead of sealing.
export function recordingFailed(id: string, item: Active, error: unknown) {
  if (active.get(id) !== item || !item.ready || item.closing) {
    return;
  }
  item.closing = item.recording.flush().then(() => {
    throw error;
  });
  item.closing.catch((err) => lost(id, item, err));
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
  if (
    stopping ||
    !item?.ready ||
    item.closing ||
    performance.now() >= item.deadline
  ) {
    return;
  }
  return item;
}

function refreshCache(id: string, item: Active, start: number) {
  if (start < item.nextRefresh || getRecording(id) !== item) {
    return;
  }
  const socket = host(id);
  if (
    !socket ||
    socket.data.membershipCheck ||
    socket.data.orgId !== item.lease.orgId
  ) {
    return;
  }
  item.nextRefresh = Number.POSITIVE_INFINITY;
  refreshSessionCache(
    id,
    item.lease,
    socket.data.userId,
    () =>
      getRecording(id) === item &&
      host(id) === socket &&
      !socket.data.membershipCheck
  ).then(
    () => {
      item.nextRefresh = performance.now() + 15 * 60_000;
    },
    () => {
      item.nextRefresh = performance.now() + 60_000;
      log.warn({ sessionId: id }, "Session cache refresh failed");
    }
  );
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
    recordHistogram("realtime.lease_renew_ms", performance.now() - start);
    if (active.get(id) !== item) {
      return;
    }
    if (!state || performance.now() >= item.deadline) {
      throw new Error("Ownership changed");
    }
    item.deadline = start + 14_000;
    if (state === "LIVE") {
      refreshCache(id, item, start);
    }
    if (state === "DRAINING" && !item.closing && !starting.get(id)?.drain) {
      // Keep renewing while delayed writes or transcript finalization drain.
      closeRecording(id).catch((err) =>
        log.error({ err, sessionId: id }, "Recording drain failed")
      );
    }
  } catch (error) {
    lost(id, item, error);
  } finally {
    item.renewing = false;
  }
}

// All recordings in this worker use the same storage configuration. Routes,
// upload cancellation and ownership checks remain local to each lease.
let storage:
  | { client: ReturnType<typeof createS3Client>; bucket: string; users: number }
  | undefined;
function acquireStorage() {
  if (!storage) {
    const config = getS3Config();
    storage = {
      client: createS3Client(config),
      bucket: config.bucket,
      users: 0,
    };
  }
  const current = storage;
  current.users++;
  return {
    client: current.client,
    bucket: current.bucket,
    release() {
      current.users--;
      if (!current.users) {
        storage = undefined;
        current.client.destroy();
      }
    },
  };
}
async function openOwner(id: string, lease: Lease, start: number) {
  const shared = acquireStorage();
  try {
    const committed: [number, number] = [0, 0];
    const recording = await openRecording(
      lease,
      shared.client,
      shared.bucket,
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
          recordingFailed(id, current, error);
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
      nextRefresh: 0,
      ready: false,
      renewing: false,
      heartbeat: setInterval(() => heartbeat(id, item), 5000),
      idle: setTimeout(() => {
        if (!host(id)) {
          closeRecording(id).catch((error) => lost(id, item, error));
        }
      }, 30_000),
      destroy: () => {
        recording.abort();
        shared.release();
      },
    };
    return item;
  } catch (err) {
    shared.release();
    throw err;
  }
}

async function acquire(id: string, scope: Scope, recovery: boolean) {
  const start = performance.now();
  const lease = await claimMeeting(scope, owner);
  if (!lease) {
    return false;
  }
  const item = await openOwner(id, lease, start);
  // Analysis restoration needs transcriptLease before audio can be admitted.
  active.set(id, item);
  const draining = recovery || item.recording.state === "DRAINING";
  try {
    if (!draining && lease.generation > 2) {
      const count = await reservedRemoteSpeakers(lease, id);
      if (active.get(id) !== item) {
        return false;
      }
      sessionManager.reserveRemoteSpeakers(id, count);
    }
    if (recovery || lease.generation > 2) {
      await resumeLiveAnalysis(id);
    }
    if (performance.now() >= item.deadline) {
      throw new Error("Lease expired during restoration");
    }
  } catch (error) {
    lost(id, item, error);
    return false;
  }
  if (active.get(id) !== item) {
    return false;
  }
  if (draining || starting.get(id)?.drain) {
    await finish(id, item);
    return false;
  }
  item.ready = true;
  return true;
}

function start(id: string, scope: Scope, recovery: boolean) {
  const fresh = !(recovery || sessionManager.hasSession(id));
  if (fresh && !sessionManager.createSession(id)) {
    return Promise.resolve(false);
  }
  async function initialize() {
    let admitted = false;
    try {
      admitted = await acquire(id, scope, recovery);
      return admitted;
    } finally {
      if (!admitted && fresh) {
        await sessionManager.closeSession(id);
      }
    }
  }
  const attempt = initialize().finally(() => starting.delete(id));
  starting.set(id, { promise: attempt, drain: recovery });
  return attempt;
}

export async function admitHost(id: string, scope: Scope) {
  const pending = starting.get(id);
  if (stopping || pending?.drain || active.get(id)?.closing) {
    return false;
  }
  if (pending || !active.has(id)) {
    try {
      if (!(await (pending?.promise ?? start(id, scope, false)))) {
        return false;
      }
    } catch (err) {
      log.error({ err, sessionId: id }, "Recording admission failed");
      return false;
    }
  }
  const item = getRecording(id);
  return (
    !!item &&
    item.lease.meetingId === scope.meetingId &&
    item.lease.orgId === scope.orgId
  );
}

export function closeRecording(id: string) {
  const item = active.get(id);
  const pending = starting.get(id);
  if (pending && !item?.ready && !item?.closing) {
    pending.drain = true;
    return pending.promise.then(() => undefined);
  }
  if (!item) {
    return sessionManager.closeSession(id);
  }
  return finish(id, item);
}

function finish(id: string, item: Active) {
  item.closing ??= seal(id, item)
    .then(() => {
      if (getSession(id)) {
        broadcast(
          id,
          JSON.stringify({ type: "session_finalized", sessionId: id })
        );
      }
      return releaseCommitments(id);
    })
    .finally(() => release(id, item));
  return item.closing;
}
async function finalAudio({ recording, timeline }: Active) {
  const samples = await recording.flush();
  // Input is fenced. Account only for the tail still missing after late writes.
  const tail = timeline.closeTail();
  if (!tail) {
    return samples;
  }
  recording.finish(tail);
  return recording.flush();
}

async function seal(id: string, item: Active) {
  const { lease } = item;
  if (!(await drainMeeting(lease))) {
    throw new Error("Owner lost before drain");
  }
  const [audio, ledger] = await Promise.allSettled([
    finalAudio(item),
    item.finalize(),
  ]);
  if (audio.status === "rejected") {
    throw audio.reason;
  }
  if (ledger.status === "rejected") {
    throw ledger.reason;
  }
  if (
    active.get(id) !== item ||
    performance.now() >= item.deadline ||
    !(await sealMeeting(lease, {
      version: 1,
      finalSamples: audio.value,
      ...ledger.value,
    }))
  ) {
    throw new Error("Owner lost before seal");
  }
}

export async function recover() {
  const contract = currentAlertContract();
  const abandoned = await prisma.meetingRuntime.findMany({
    where: {
      sessionId: { not: null },
      // Filter before LIMIT so another rollout cannot monopolize recovery.
      AND: [
        contract.startsWith("grouped-v2:")
          ? { alertContract: contract }
          : { OR: [{ alertContract: null }, { alertContract: contract }] },
      ],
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
    if (stopping) {
      break;
    }
    const id = row.sessionId;
    const orgId = row.meeting.client?.orgId;
    if (!(id && orgId) || active.has(id) || starting.has(id)) {
      continue;
    }
    await start(id, { meetingId: row.meetingId, orgId }, true).catch((err) =>
      log.error({ err, sessionId: id }, "Recording recovery failed")
    );
  }
}

export function startRecovery() {
  stopping = false;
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
    stopping = true;
    clearInterval(timer);
    await Promise.all([pending, checking]);
    const restoring = await Promise.allSettled(
      Array.from(starting.values(), ({ promise }) => promise)
    );
    const draining = await Promise.allSettled(
      Array.from(active, async ([id, item]) => {
        item.ready = false;
        try {
          if (!item.closing) {
            await item.recording.flush();
          }
        } finally {
          // A host disconnect or heartbeat may start a drain during the flush.
          if (item.closing) {
            await item.closing;
          } else {
            release(id, item);
          }
        }
      })
    );
    const failures = [...restoring, ...draining].flatMap((result) =>
      result.status === "rejected" ? [result.reason] : []
    );
    if (failures.length) {
      throw new AggregateError(failures, "Recording shutdown failed");
    }
  };
}
