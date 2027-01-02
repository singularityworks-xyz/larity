import { beforeEach, expect, test } from "bun:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { getMetricsSnapshot, resetMetrics } from "@larity/stt/metrics";
import {
  acknowledgeAlert,
  addConnection,
  removeConnection,
  __test_only_reset as reset,
} from "../../sessions/session";
import type { RealtimeSocket } from "../../transport/types";
import type { ActiveAlert } from "./active-alerts";
import type { ReadAudience } from "./alert-audience";
import {
  handleAlertChannel,
  handleBroadcastSessionChannel,
  publishGroupedAlert,
} from "./meeting-forwarding";
import { createMembershipSweep } from "./membership-sweep";
import { confirmConnection, pauseParticipants } from "./participant-access";

const channel = "meeting.alert.room.shared";
const message = JSON.stringify({
  type: "alert",
  id: "item",
  grouped: true,
  category: "policy_violation",
  routing: "shared",
  sessionId: "room",
});
const removal = JSON.stringify({ type: "alert_retracted", id: "item" });
const host = { userId: "host", role: "HOST" as const, orgId: "org" };
const peer = { userId: "peer", role: "PARTICIPANT" as const, orgId: "org" };
const all: ReadAudience = async () => [host, peer];
interface Packet {
  deliveryId: string;
  id: string;
  type: string;
}
function acknowledge(ws: RealtimeSocket, p: Packet) {
  acknowledgeAlert(ws, {
    type: "alert_ack",
    deliveryId: p.deliveryId,
    id: p.id,
  });
}
function connect(userId: string, respond = true) {
  const events: Packet[] = [];
  const ws: RealtimeSocket = {
    data: {
      userId,
      sessionId: "room",
      role: userId === "host" ? "host" : "participant",
      orgId: "org",
      connectedAt: 1,
      lastFrameTs: 1,
      name: "",
    },
    close: () => undefined,
    send(raw) {
      const event = JSON.parse(String(raw));
      events.push(event);
      if (respond) {
        acknowledge(ws, event);
      }
    },
  };
  addConnection("room", ws);
  return { ws, events };
}
beforeEach(reset);
const send = (load = all, timeout = 10) =>
  publishGroupedAlert(channel, message, load, timeout);
test("every authorized viewer must confirm the exact event, separately from its withdrawal", async () => {
  resetMetrics();
  const own = connect("host"),
    other = connect("peer");
  expect(await send()).toBe(2);
  expect(await send()).toBe(2);
  expect(own.events).toHaveLength(1);
  expect(other.events).toHaveLength(1);
  expect(other.events[0]?.deliveryId).not.toBe(own.events[0]?.deliveryId);
  expect(await publishGroupedAlert(channel, removal, all, 10)).toBe(2);
  expect(own.events.map((p) => p.type)).toEqual(["alert", "alert_retracted"]);
  expect(own.events[0]?.deliveryId).not.toBe(own.events[1]?.deliveryId);
  expect(getMetricsSnapshot().counters["realtime.alert_ack_total"]).toBe(4);
});

test("visibility requires the queued delivery for the same socket and counts only once", async () => {
  resetMetrics();
  const own = connect("host");
  const other = connect("peer");
  await send();
  const receipt = {
    type: "alert_visible",
    id: "item",
    deliveryId: own.events[0]?.deliveryId,
  };
  acknowledgeAlert(other.ws, receipt);
  expect(
    getMetricsSnapshot().counters["realtime.alert_visible_total"]
  ).toBeUndefined();
  acknowledgeAlert(own.ws, receipt);
  acknowledgeAlert(own.ws, receipt);
  expect(getMetricsSnapshot().counters["realtime.alert_visible_total"]).toBe(1);
  await publishGroupedAlert(channel, removal, all, 10);
  acknowledgeAlert(other.ws, {
    ...receipt,
    deliveryId: other.events[0]?.deliveryId,
  });
  expect(getMetricsSnapshot().counters["realtime.alert_visible_total"]).toBe(1);
});
test("an unconfirmed shared delivery retries once after reauthorization, then fails without duplicating confirmed viewers", async () => {
  const own = connect("host"),
    other = connect("peer", false);
  let reads = 0;
  await expect(
    send(() => {
      reads++;
      return Promise.resolve([host, peer]);
    })
  ).rejects.toThrow();
  expect(reads).toBe(2);
  expect(own.events).toHaveLength(1);
  expect(other.events).toHaveLength(2);
  expect(other.events[0]?.deliveryId).not.toBe(other.events[1]?.deliveryId);
  const replacement = connect("peer");
  expect(await send()).toBe(2);
  expect(replacement.events).toHaveLength(1);
  expect(own.events).toHaveLength(1);
});
test("a lost first receipt can recover on one fresh offer", async () => {
  const { ws, events } = connect("host", false);
  ws.send = (raw) => {
    const p = JSON.parse(String(raw));
    events.push(p);
    if (events.length === 2) {
      acknowledge(ws, p);
    }
  };
  expect(await send()).toBe(1);
  expect(events).toHaveLength(2);
});
test("a retry never bypasses a revocation, and a receipt for another viewer, ID or attempt has no effect", async () => {
  const own = connect("host"),
    other = connect("peer", false);
  let first: Packet | undefined;
  other.ws.send = (raw) => {
    const event: Packet = JSON.parse(String(raw));
    other.events.push(event);
    first ??= event;
    acknowledge(own.ws, event);
    acknowledge(other.ws, { ...event, id: "different" });
    if (first !== event) {
      acknowledge(other.ws, first);
    }
  };
  await expect(send()).rejects.toThrow();
  expect(other.events).toHaveLength(2);
  let calls = 0;
  other.events.length = 0;
  await expect(
    send(async () => (++calls === 1 ? [host, peer] : [host]))
  ).rejects.toThrow();
  expect(other.events).toHaveLength(1);
});
test("a closed or replaced socket fails its in-flight delivery immediately", async () => {
  for (const replace of [false, true]) {
    const { ws } = connect("host", false);
    ws.send = (raw) => {
      if (replace) {
        connect("host");
      } else {
        removeConnection("room", "host", ws);
      }
      acknowledge(ws, JSON.parse(String(raw)));
    };
    await expect(send(all, 2000)).rejects.toThrow();
  }
}, 1000);
test("absence, unavailable authority, a gated socket and a throwing socket are failed deliveries", async () => {
  await expect(send()).rejects.toThrow();
  const { ws, events } = connect("host");
  await expect(
    send(() => Promise.reject(new Error("offline")))
  ).rejects.toThrow();
  await expect(send(async () => [])).rejects.toThrow();
  ws.data.membershipCheck = Symbol("paused");
  await expect(send()).rejects.toThrow();
  expect(events).toHaveLength(0);
  ws.data.membershipCheck = undefined;
  ws.send = () => {
    throw new Error("closed");
  };
  await expect(send()).rejects.toThrow();
});
test("personal alerts remain private with no fallback to shared or other recipients", async () => {
  const own = connect("host"),
    other = connect("peer");
  const privateMessage = JSON.stringify({
    ...JSON.parse(message),
    category: "self_contradiction",
    routing: "personal",
    targetUserId: "peer",
    speaker: { type: "TEAM", userId: "peer", confidence: 1 },
  });
  const route = "meeting.alert.room.user.peer";
  await expect(
    publishGroupedAlert(channel, privateMessage, all, 10)
  ).rejects.toThrow();
  await expect(
    publishGroupedAlert(route, privateMessage, async () => [host], 10)
  ).rejects.toThrow();
  expect(await publishGroupedAlert(route, privateMessage, all, 10)).toBe(1);
  expect(own.events).toHaveLength(0);
  expect(other.events).toHaveLength(1);
});

test("later recovery cannot hide a missing authorized viewer by shrinking the shared audience", async () => {
  const own = connect("host"),
    peerSocket = connect("peer", false);
  await expect(send()).rejects.toThrow();
  removeConnection("room", "peer", peerSocket.ws);
  await expect(send()).rejects.toThrow();
  expect(own.events).toHaveLength(1);
  const replacement = connect("peer");
  expect(await send()).toBe(2);
  expect(replacement.events).toHaveLength(1);
  expect(own.events).toHaveLength(1);
});

test("an unresolved backlog cannot suppress fresh warnings to healthy viewers", async () => {
  const { ws, events } = connect("host");
  const spilled = new Map<string, string[]>();
  const overflow = {
    read: (key: string) => Promise.resolve(spilled.get(key) ?? []),
    write: (key: string, missing: readonly string[]) => {
      if (missing.length) {
        spilled.set(key, [...missing]);
      } else {
        spilled.delete(key);
      }
      return Promise.resolve();
    },
  };
  const publish = (body: string) =>
    publishGroupedAlert(channel, body, all, 10, overflow);
  ws.data.membershipCheck = Symbol("offline");
  for (let i = 0; i < 256; i++) {
    const body = JSON.stringify({
      ...JSON.parse(message),
      id: `unconfirmed-${i}`,
    });
    await expect(publish(body)).rejects.toThrow();
  }
  ws.data.membershipCheck = undefined;
  await expect(send()).resolves.toBe(1);
  expect(events).toHaveLength(1);
  const disconnected = connect("peer", false);
  const next = JSON.stringify({ ...JSON.parse(message), id: "overflow" });
  await expect(publish(next)).rejects.toThrow();
  expect([...spilled.values()]).toEqual([["peer"]]);
  removeConnection("room", "peer", disconnected.ws);
  await expect(publish(next)).rejects.toThrow();
  expect(
    await publish(JSON.stringify({ ...JSON.parse(message), id: "fresh" }))
  ).toBe(1);
  expect(events).toHaveLength(3);
  const replacement = connect("peer");
  expect(await publish(next)).toBe(2);
  expect(replacement.events).toHaveLength(1);
  expect(spilled.size).toBe(0);
});

test("legacy delivery cannot use a replaced socket after authorization", async () => {
  const own = connect("host", false);
  const previous = connect("peer", false);
  let replacement: ReturnType<typeof connect> | undefined;
  own.ws.send = () => {
    replacement = connect("peer", false);
  };
  await handleAlertChannel(channel, message, all);
  expect(previous.events).toHaveLength(0);
  expect(replacement?.events).toHaveLength(0);
});

const unavailable = () =>
  createMembershipSweep(() => Promise.reject(new Error("Offline")))();

test("a late SQL continuation cannot beat a delayed timer and release a stale warning", async () => {
  const { ws, events } = connect("host");
  await unavailable();
  const now = performance.now;
  let clock = 0;
  try {
    performance.now = () => clock;
    await expect(
      send(async () => {
        await Promise.resolve();
        clock += 501;
        return [host];
      })
    ).rejects.toThrow();
    expect(events).toEqual([]);
    expect(ws.data.membershipCheck).toBeDefined();
    expect(await send()).toBe(1);
  } finally {
    performance.now = now;
  }
});

const peerRoute = "meeting.alert.room.user.peer";
const priorSpeaker = {
  type: "TEAM" as const,
  userId: "peer",
  name: "Peer",
  speakerId: "spk_1",
  diarizationIndices: [1000],
  isCurrentUser: false,
  confidence: 1,
};
const privateWarning = JSON.stringify({
  ...JSON.parse(message),
  category: "self_contradiction",
  routing: "personal",
  targetUserId: "peer",
  speaker: priorSpeaker,
});
const detached = {
  ...peer,
  speakerMappings: { 1000: { speaker: { type: "EXTERNAL" } } },
};

test("reconnect replays withdrawals only after authorization and only to their audience", async () => {
  const own = connect("host");
  const other = connect("peer");
  expect(await send()).toBe(2);
  removeConnection("room", "peer", other.ws);
  expect(await publishGroupedAlert(channel, removal, all, 10)).toBe(1);
  await expect(
    publishGroupedAlert(
      peerRoute,
      JSON.stringify({ type: "alert_retracted", id: "private-item" }),
      all,
      10
    )
  ).rejects.toThrow();

  const denied = connect("peer");
  await confirmConnection(denied.ws, Promise.resolve(), async () => [host]);
  expect(denied.events).toEqual([]);
  const peerRejoined = connect("peer");
  const hostRejoined = connect("host");
  await confirmConnection(peerRejoined.ws, Promise.resolve(), all);
  await confirmConnection(hostRejoined.ws, Promise.resolve(), all);
  expect(peerRejoined.events.map((item) => item.id)).toEqual([
    "item",
    "private-item",
  ]);
  expect(hostRejoined.events.map((item) => item.id)).toEqual(["item"]);
  expect(own.events.map((item) => item.type)).toEqual([
    "alert",
    "alert_retracted",
  ]);
});

test("persisted corrections reconcile on a fresh room, and replies for replaced sockets stay fenced", async () => {
  const first = connect("peer");
  const prior = Promise.withResolvers<{ id: string }[]>();
  await confirmConnection(
    first.ws,
    Promise.resolve(),
    all,
    1000,
    () => prior.promise
  );
  const replacement = connect("peer");
  await confirmConnection(
    replacement.ws,
    Promise.resolve(),
    all,
    1000,
    async () => [{ id: "archived-warning" }]
  );
  prior.resolve([{ id: "stale-socket" }]);
  await Promise.resolve();
  expect(first.events).toEqual([]);
  expect(replacement.events.map((item) => item.id)).toEqual([
    "archived-warning",
  ]);
});

test("a detached voice cannot deliver a queued personal warning to a member who still has room access", async () => {
  const own = connect("host");
  const other = connect("peer");
  const load = async () => [host, detached];
  await handleAlertChannel(peerRoute, privateWarning, load);
  await expect(
    publishGroupedAlert(peerRoute, privateWarning, load, 10)
  ).rejects.toThrow();
  expect(own.events).toHaveLength(0);
  expect(other.events).toHaveLength(0);
  // Withdrawing the old card still requires the original viewer.
  expect(await publishGroupedAlert(peerRoute, removal, load, 10)).toBe(1);
  expect(other.events.map((p) => p.type)).toEqual(["alert_retracted"]);
});

test("a corrected speaker stops the personal retry even when their meeting role is unchanged", async () => {
  const other = connect("peer", false);
  const original = {
    ...peer,
    speakerMappings: { 1000: { speaker: priorSpeaker } },
  };
  let reads = 0;
  const load = async () => [++reads === 1 ? original : detached];
  await expect(
    publishGroupedAlert(peerRoute, privateWarning, load, 10)
  ).rejects.toThrow();
  expect(reads).toBe(2);
  expect(other.events).toHaveLength(1);
});

test("a personal warning cannot outlive either a contact assignment or a new teammate on the same remote voice", async () => {
  const viewer = connect("peer");
  for (const speakerMappings of [
    { spk_1000: "contact" },
    { 1000: { speaker: { ...priorSpeaker, userId: "other" } } },
    { 1000: null, spk_1000: { speaker: priorSpeaker } },
    { 1000: { speaker: priorSpeaker, clientMemberId: "contact" } },
  ]) {
    await handleAlertChannel(peerRoute, privateWarning, async () => [
      { ...peer, speakerMappings },
    ]);
  }
  expect(viewer.events).toHaveLength(0);
  await handleAlertChannel(peerRoute, privateWarning, async () => [
    {
      ...peer,
      speakerMappings: {
        1000: { speaker: priorSpeaker },
        spk_1000: "prior-contact",
      },
    },
  ]);
  expect(viewer.events).toHaveLength(1);
});

function detachDuringRead(index = 1000) {
  handleBroadcastSessionChannel(
    "meeting.speaker.room",
    JSON.stringify({
      type: "participant_role_changed",
      sessionId: "room",
      previousId: priorSpeaker.speakerId,
      speakers: [
        {
          ...priorSpeaker,
          type: "EXTERNAL",
          userId: undefined,
          speakerId: `spk_${index}`,
          name: "Speaker",
          diarizationIndices: [index],
        },
      ],
    })
  );
}
test("a role change during the membership lookup fences stale personal sends on both paths", async () => {
  const other = connect("peer");
  const pending = () => {
    const before = [peer];
    detachDuringRead();
    return Promise.resolve(before);
  };
  await handleAlertChannel(peerRoute, privateWarning, pending);
  await expect(
    publishGroupedAlert(peerRoute, privateWarning, pending, 10)
  ).rejects.toThrow();
  expect(other.events.filter((p) => p.type === "alert")).toHaveLength(0);
});
test("a role change during reauthorization cancels the private retry", async () => {
  const other = connect("peer", false);
  let reads = 0;
  const pending = () => {
    if (++reads === 2) {
      detachDuringRead();
    }
    return Promise.resolve([peer]);
  };
  await expect(
    publishGroupedAlert(peerRoute, privateWarning, pending, 10)
  ).rejects.toThrow();
  expect(reads).toBe(2);
  expect(other.events.filter((p) => p.type === "alert")).toHaveLength(1);
});
test("an unrelated voice correction does not stop private delivery or a withdrawal", async () => {
  const other = connect("peer");
  const elsewhere = () => {
    detachDuringRead(1001);
    return Promise.resolve([peer]);
  };
  expect(
    await publishGroupedAlert(peerRoute, privateWarning, elsewhere, 10)
  ).toBe(1);
  expect(
    await publishGroupedAlert(
      peerRoute,
      removal,
      () => {
        detachDuringRead();
        return Promise.resolve([peer]);
      },
      10
    )
  ).toBe(1);
  expect(
    other.events
      .filter((p) => p.type === "alert_retracted" || p.type === "alert")
      .map((p) => p.type)
  ).toEqual(["alert", "alert_retracted"]);
});

test("a fresh alert grant can resume only the same viewer paused by a failed roster sweep", async () => {
  resetMetrics();
  const own = connect("host");
  const other = connect("peer");
  await unavailable();
  expect(own.ws.data.membershipCheck).toBeDefined();
  expect(await send(async () => [host, { ...peer, orgId: "different" }])).toBe(
    1
  );
  expect(own.ws.data.membershipCheck).toBeUndefined();
  expect(other.ws.data.membershipCheck).toBeDefined();
  expect(other.events).toEqual([]);
  expect(await send()).toBe(2);
  expect(other.events).toHaveLength(1);
  expect(own.events).toHaveLength(1);
  expect(
    getMetricsSnapshot().counters["realtime.membership_sweep_unavailable_total"]
  ).toBe(1);
});

test("a grant read before another sweep failure cannot clear it or a lost subscription", async () => {
  const viewer = connect("host");
  await unavailable();
  const barrier = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const attempt = send(async () => {
    reading.resolve();
    await barrier.promise;
    return [host];
  });
  await reading.promise;
  await unavailable();
  barrier.resolve();
  await expect(attempt).rejects.toThrow();
  pauseParticipants();
  await expect(send()).rejects.toThrow();
  expect(viewer.events).toEqual([]);
});

test("a fresh alert grant cannot hide a concurrent revocation from the next sweep", async () => {
  const viewer = connect("host");
  await unavailable();
  const barrier = Promise.withResolvers<void>();
  const tick = createMembershipSweep(async () => {
    await barrier.promise;
    return [];
  })();
  expect(await send()).toBe(1);
  barrier.resolve();
  await tick;
  expect(viewer.ws.data.membershipCheck).toBeDefined();
  await expect(send()).rejects.toThrow();
  expect(viewer.events).toHaveLength(1);
});

test("an incident stop prevents retries, recovery sends and forwarded withdrawals without closing membership", async () => {
  const own = connect("host");
  const other = connect("peer", false);
  let reads = 0;
  const load: ReadAudience = () => {
    reads++;
    return Promise.resolve(
      [host, peer].map((viewer) => ({
        ...viewer,
        alertsStopped: reads > 1,
      }))
    );
  };
  await expect(send(load)).rejects.toThrow();
  expect(reads).toBe(2);
  expect(other.events).toHaveLength(1);
  await expect(send(load)).rejects.toThrow();
  await expect(
    publishGroupedAlert(channel, removal, load, 10)
  ).rejects.toThrow();
  await handleAlertChannel(channel, message, load);
  await handleAlertChannel(channel, removal, load);
  expect(other.events).toHaveLength(1);
  expect(own.events).toHaveLength(1);
  expect(own.ws.data.membershipCheck).toBeUndefined();
  expect(other.ws.data.membershipCheck).toBeUndefined();
});

test("disputed attribution at the source or in the latest roster withholds coaching while allowing cleanup", async () => {
  const viewer = connect("peer");
  const speaker = { ...priorSpeaker, nameDisputed: true };
  const disputed = JSON.stringify({ ...JSON.parse(privateWarning), speaker });
  const roster = async () => [
    { ...peer, speakerMappings: { 1000: { speaker } } },
  ];
  await handleAlertChannel(peerRoute, disputed, all);
  await handleAlertChannel(peerRoute, privateWarning, roster);
  expect(viewer.events).toHaveLength(0);
  expect(await publishGroupedAlert(peerRoute, removal, roster, 10)).toBe(1);
});

test("a reconnect gets still-active warnings for its original and current audience only", async () => {
  const sent: Array<{ id: string; audience?: string[] }> = [];
  const now = Date.now();
  const valid = { id: "visible", type: "alert" as const, severity: "high" };
  const journal = {
    read: async () => [
      {
        message: valid,
        audience: ["peer"],
        expiresAt: now + 20_000,
        retainUntil: now + 30_000,
      },
      {
        message: { ...valid, id: "expired" },
        audience: ["peer"],
        expiresAt: now,
        retainUntil: now + 30_000,
      },
      {
        message: { ...valid, id: "withdrawn" },
        audience: ["peer"],
        expiresAt: now + 20_000,
        retainUntil: now + 30_000,
      },
      {
        message: { ...valid, id: "other" },
        audience: ["host"],
        expiresAt: now + 20_000,
        retainUntil: now + 30_000,
      },
      {
        message: { ...valid, id: "private", speaker: priorSpeaker },
        recipient: "peer",
        audience: ["peer"],
        expiresAt: now + 20_000,
        retainUntil: now + 30_000,
      },
    ],
    write(
      _session: string,
      _recipient: string | undefined,
      alert: { id: string },
      audience?: string[]
    ) {
      sent.push({ id: alert.id, audience });
    },
  };
  connect("host");
  await publishGroupedAlert(channel, message, all, 10, undefined, journal);
  expect(sent).toEqual([{ id: "item", audience: ["host", "peer"] }]);
  const onlyCurrent = async () => [host, detached];
  const viewer = connect("peer");
  await confirmConnection(
    viewer.ws,
    Promise.resolve(),
    onlyCurrent,
    1000,
    async () => [{ id: "withdrawn" }],
    journal
  );
  await nextTurn();
  expect(viewer.events).toMatchObject([
    { id: "withdrawn", type: "alert_retracted" },
    { id: "visible", type: "alert", replayUntil: now + 20_000 },
  ]);
});

test("withdrawal during a reconnect read cannot resurrect the warning", async () => {
  connect("host");
  const viewer = connect("peer");
  const rows = Promise.withResolvers<ActiveAlert[]>();
  const journal = {
    read: () => rows.promise,
    write: () => undefined,
  };
  await confirmConnection(
    viewer.ws,
    Promise.resolve(),
    all,
    1000,
    async () => [],
    journal
  );
  const now = Date.now();
  await publishGroupedAlert(channel, removal, all, 10, undefined, journal);
  rows.resolve([
    {
      message: { id: "item", type: "alert" },
      audience: ["peer"],
      expiresAt: now + 10_000,
      retainUntil: now + 30_000,
    },
  ]);
  await nextTurn();
  expect(viewer.events.map(({ type }) => type)).toEqual(["alert_retracted"]);
});

test("failure to load durable corrections withholds active replay", async () => {
  const viewer = connect("peer");
  let journalReads = 0;
  const journal = {
    read() {
      journalReads++;
      return Promise.resolve([]);
    },
    write: () => undefined,
  };
  await confirmConnection(
    viewer.ws,
    Promise.resolve(),
    all,
    1000,
    () => Promise.reject(new Error("unavailable")),
    journal
  );
  await nextTurn();
  expect(journalReads).toBe(0);
  expect(viewer.events).toEqual([]);
});
