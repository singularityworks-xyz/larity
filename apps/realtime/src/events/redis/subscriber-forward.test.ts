import { beforeEach, describe, expect, test } from "bun:test";
import { getMetricsSnapshot, resetMetrics } from "@larity/stt/metrics";
import {
  addConnection,
  __test_only_reset as resetSessions,
} from "../../sessions/session";
import type { RealtimeSocket } from "../../transport/types";
import {
  handleAlertChannel,
  handleBroadcastSessionChannel,
  handleProcessedChannel,
} from "./meeting-forwarding";
import { handleSttChannel } from "./stt-forwarding";

function makeSocket(userId = "u1"): RealtimeSocket & { sent: unknown[] } {
  const sent: unknown[] = [];
  const socket = {
    close: () => undefined,
    data: {
      connectedAt: Date.now(),
      lastFrameTs: Date.now(),
      name: "",
      orgId: "default",
      role: "host" as const,
      sessionId: "s1",
      userId,
    },
    send: (data: unknown) => {
      sent.push(data);
    },
    sent,
  };
  return socket;
}

function connectUser(sessionId = "s1", userId = "u1") {
  const socket = makeSocket(userId);
  addConnection(sessionId, {
    ...socket,
    data: { ...socket.data, sessionId, userId },
  } as RealtimeSocket);
  return socket;
}

const forward = (channel: string, message: string) =>
  handleAlertChannel(channel, message, () =>
    Promise.resolve(
      ["u1", "u2"].map((userId) => ({
        userId,
        role: "HOST" as const,
        orgId: "default",
      }))
    )
  );

describe("verbatim Redis forwarding (P5.1)", () => {
  beforeEach(() => {
    resetSessions();
  });

  test("new-shape STT forwards byte-identical (no re-stringify)", () => {
    const socket = connectUser();
    const message = JSON.stringify({
      channel: 1,
      confidence: 0.9,
      diarizationIndex: 1001,
      duration: 1,
      isFinal: false,
      sessionId: "s1",
      speechTimestamp: 1000,
      start: 0,
      transcript: "hello",
      ts: 1001,
      type: "stt_partial",
    });
    expect(handleSttChannel("meeting.stt.partial.s1", message)).toBe(true);
    expect(socket.sent).toEqual([message]);
  });

  test("processed events forward verbatim", () => {
    const socket = connectUser();
    const message = JSON.stringify({
      meetingId: "m1",
      sessionId: "s1",
      status: "complete",
      type: "meeting_processed",
    });
    expect(handleProcessedChannel("meeting.processed.s1", message)).toBe(true);
    expect(socket.sent).toEqual([message]);
  });

  test("alerts forward verbatim to shared channel", async () => {
    const socket = connectUser();
    const message = JSON.stringify({ id: "a1", type: "alert" });
    await forward("meeting.alert.s1.shared", message);
    expect(socket.sent).toEqual([message]);
  });

  test("alerts route verbatim to the personal channel", async () => {
    const shared = connectUser("s1", "u1");
    const personal = connectUser("s1", "u2");
    const message = JSON.stringify({ id: "a2", type: "alert" });
    await forward("meeting.alert.s1.user.u2", message);
    expect(personal.sent).toEqual([message]);
    expect(shared.sent).toEqual([]);
  });

  test("corrupt alert payloads still drop before broadcast", async () => {
    const socket = connectUser();
    await forward("meeting.alert.s1.shared", "{not json");
    expect(socket.sent).toEqual([]);
  });

  test("utterance/topic/ledger broadcast path is untouched", () => {
    const socket = connectUser();
    const message = JSON.stringify({ utteranceId: "u_1" });
    expect(handleBroadcastSessionChannel("meeting.utterance.s1", message)).toBe(
      true
    );
    expect(socket.sent).toEqual([message]);
  });

  test("a role update only reaches the room named in both the payload and the channel", () => {
    const own = connectUser("s1", "u1");
    const other = connectUser("s2", "u2");
    const update = {
      type: "participant_role_changed",
      sessionId: "s1",
      previousId: "spk_1",
      speakers: [
        {
          speakerId: "spk_1002",
          type: "EXTERNAL",
          name: "Speaker 3",
          isCurrentUser: false,
          confidence: 1,
          diarizationIndices: [1002],
        },
      ],
    };
    const raw = JSON.stringify(update);
    for (const match of ["meeting.speaker.s2", "meeting.speaker.s1.extra"]) {
      handleBroadcastSessionChannel(match, raw);
    }
    handleBroadcastSessionChannel("meeting.speaker.s1", "not-json");
    expect(handleBroadcastSessionChannel("meeting.speaker.s1", raw)).toBe(true);
    expect(own.sent).toEqual([raw]);
    expect(other.sent).toEqual([]);
  });
});

test("misrouted private events, mismatched sessions and forged targets never reach a socket", async () => {
  resetSessions();
  const one = connectUser("s1", "u1");
  const two = connectUser("s1", "u2");
  const other = connectUser("s2", "u1");
  const warning = {
    id: "x",
    type: "alert",
    category: "risky_commitment",
    routing: "personal",
    targetUserId: "u1",
    sessionId: "s1",
    speaker: { userId: "u1", type: "TEAM", confidence: 1 },
  };
  const payload = JSON.stringify(warning);
  await forward("meeting.alert.s1.shared", payload);
  await forward(
    "meeting.alert.s1.shared",
    JSON.stringify({ ...warning, routing: "shared", targetUserId: undefined })
  );
  await forward("meeting.alert.s1.user.u2", payload);
  await forward(
    "meeting.alert.s1.user.u2",
    JSON.stringify({ ...warning, targetUserId: "u2" })
  );
  await forward("meeting.alert.s2.user.u1", payload);
  await forward("meeting.alert.s1.user.u1.extra", payload);
  expect([one.sent, two.sent, other.sent]).toEqual([[], [], []]);
  await forward("meeting.alert.s1.user.u1", payload);
  expect([one.sent, two.sent, other.sent]).toEqual([[payload], [], []]);
  resetSessions();
});

test("revoked viewers cannot receive shared or private alerts on still-open sockets", async () => {
  resetSessions();
  const one = connectUser("s1", "u1");
  const removed = connectUser("s1", "u2");
  const otherOrg = connectUser("s1", "u3");
  const changedRole = connectUser("s1", "u4");
  const load = () =>
    Promise.resolve([
      { orgId: "default", userId: "u1", role: "HOST" as const },
      { orgId: "other", userId: "u3", role: "HOST" as const },
      { orgId: "default", userId: "u4", role: "PARTICIPANT" as const },
    ]);
  const common = {
    id: "warning",
    type: "alert",
    grouped: true,
    sessionId: "s1",
  };
  const shared = JSON.stringify({
    ...common,
    category: "information_risk",
    routing: "shared",
  });
  const privateMessage = JSON.stringify({
    ...common,
    category: "tone_warning",
    routing: "personal",
    targetUserId: "u2",
    speaker: { userId: "u2", type: "TEAM", confidence: 1 },
  });
  await handleAlertChannel("meeting.alert.s1.shared", shared, load);
  await handleAlertChannel("meeting.alert.s1.user.u2", privateMessage, load);
  expect(one.sent).toEqual([shared]);
  expect([removed.sent, otherOrg.sent, changedRole.sent]).toEqual([[], [], []]);
  resetSessions();
});

test("an unavailable audience lookup or malformed grouped identity fails closed", async () => {
  resetSessions();
  const socket = connectUser();
  const noAccess = () => Promise.reject(new Error("unavailable"));
  const grant = () =>
    Promise.resolve([
      { userId: "u1", orgId: "default", role: "HOST" as const },
    ]);
  const base = {
    id: "warning",
    type: "alert",
    grouped: true,
    sessionId: "s1",
    routing: "shared",
    category: "policy_violation",
  };
  const channel = "meeting.alert.s1.shared";
  await handleAlertChannel(channel, JSON.stringify(base), noAccess);
  for (const patch of [
    { sessionId: undefined },
    { category: undefined, alertType: "tone_warning" },
    { alertType: "risky_commitment" },
    { routing: "both" },
  ]) {
    await handleAlertChannel(
      channel,
      JSON.stringify({ ...base, ...patch }),
      grant
    );
  }
  expect(socket.sent).toEqual([]);
  resetSessions();
});

test("a simultaneous burst uses one room check and a later alert must recheck grants", async () => {
  resetSessions();
  const viewers = Array.from({ length: 15 }, (_, i) =>
    connectUser("s1", `v${i}`)
  );
  let reads = 0;
  const load = (sessionId: string) => {
    expect(sessionId).toBe("s1");
    reads++;
    return Promise.resolve(
      viewers.slice(reads > 1 ? 1 : 0).map((v) => ({
        userId: v.data.userId,
        orgId: "default",
        role: "HOST" as const,
      }))
    );
  };
  const channel = "meeting.alert.s1.shared";
  const send = (id: string) =>
    handleAlertChannel(channel, JSON.stringify({ type: "alert", id }), load);
  await Promise.all([send("first"), send("second"), send("third")]);
  expect(reads).toBe(1);
  await send("last");
  expect(reads).toBe(2);
  expect(viewers[0]?.sent).toHaveLength(3);
  expect(viewers.every((v, i) => v.sent.length === (i ? 4 : 3))).toBe(true);
  resetSessions();
});

test("a late audience read can never send to a replacement connection", async () => {
  resetSessions();
  const before = connectUser();
  const wait = Promise.withResolvers<void>();
  const load = async () => {
    await wait.promise;
    return [{ userId: "u1", orgId: "default", role: "HOST" as const }];
  };
  const pending = handleAlertChannel(
    "meeting.alert.s1.shared",
    JSON.stringify({ type: "alert", id: "first" }),
    load
  );
  const after = connectUser();
  wait.resolve();
  await pending;
  expect([before.sent, after.sent]).toEqual([[], []]);
  resetSessions();
});

test("events submitted after a lookup starts are ordered behind a new authorization check", async () => {
  resetSessions();
  const socket = connectUser();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const records: string[] = [];
  const load = async () => {
    records.push("query");
    if (records.length === 1) {
      started.resolve();
      await release.promise;
      return [{ userId: "u1", orgId: "default", role: "HOST" as const }];
    }
    return [];
  };
  const channel = "meeting.alert.s1.shared";
  const first = JSON.stringify({ type: "alert", id: "a" });
  const initial = handleAlertChannel(channel, first, load);
  await started.promise;
  const later = handleAlertChannel(
    channel,
    JSON.stringify({ type: "alert", id: "b" }),
    load
  );
  release.resolve();
  await Promise.all([initial, later]);
  expect(records.length).toBe(2);
  expect(socket.sent).toEqual([first]);
  resetSessions();
});

test("a stalled lookup denies its batch, bounds outstanding reads and ignores late grants", async () => {
  resetSessions();
  const socket = connectUser();
  const wait = Promise.withResolvers<void>();
  let reads = 0;
  const channel = "meeting.alert.s1.shared";
  const load = async () => {
    reads++;
    await wait.promise;
    return [{ userId: "u1", orgId: "default", role: "HOST" as const }];
  };
  const send = (id: string) =>
    handleAlertChannel(channel, JSON.stringify({ type: "alert", id }), load);
  const initial = send("stale");
  try {
    expect(
      await Promise.race([
        initial.then(() => "denied"),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("stuck"), 800)
        ),
      ])
    ).toBe("denied");
    await Promise.all([send("while slow"), send("still slow")]);
    expect(reads).toBe(1);
  } finally {
    wait.resolve();
    await initial;
  }
  await send("fresh");
  expect(socket.sent).toEqual([JSON.stringify({ type: "alert", id: "fresh" })]);
  expect(reads).toBe(2);
  resetSessions();
});

test("reopening a room does not inherit a closed room’s stalled authorization", async () => {
  resetSessions();
  const before = connectUser();
  const wait = Promise.withResolvers<void>();
  const channel = "meeting.alert.s1.shared";
  const message = JSON.stringify({ type: "alert", id: "new" });
  const initial = handleAlertChannel(
    channel,
    JSON.stringify({ type: "alert", id: "old" }),
    async () => {
      await wait.promise;
      return [{ userId: "u1", orgId: "default", role: "HOST" as const }];
    }
  );
  resetSessions();
  const after = connectUser();
  const next = forward(channel, message);
  try {
    expect(
      await Promise.race([
        next.then(() => "fresh"),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("stuck"), 100)
        ),
      ])
    ).toBe("fresh");
  } finally {
    wait.resolve();
    await Promise.all([initial, next]);
  }
  expect([before.sent, after.sent]).toEqual([[], [message]]);
  resetSessions();
});

test("failed permission checks count every withheld display even inside a batch", async () => {
  resetMetrics();
  resetSessions();
  connectUser();
  connectUser("s1", "u2");
  const send = () =>
    handleAlertChannel(
      "meeting.alert.s1.shared",
      JSON.stringify({
        type: "alert",
        id: "alert",
        category: "missing_clarity",
      }),
      () => Promise.reject(new Error("Unavailable"))
    );
  await Promise.all([send(), send()]);
  expect(getMetricsSnapshot().counters).toMatchObject({
    "realtime.alert_membership_unavailable_total": 1,
    "realtime.alert_displays_withheld_total": 4,
  });
  resetSessions();
});
