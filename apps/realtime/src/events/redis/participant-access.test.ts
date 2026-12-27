import { beforeEach, expect, test } from "bun:test";
import {
  addConnection,
  __test_only_reset as resetSessions,
  sendToUser,
} from "../../sessions/session";
import type { RealtimeSocket } from "../../transport/types";
import { handleBroadcastSessionChannel as meeting } from "./meeting-forwarding";
import {
  handleMembershipChange,
  pauseParticipants,
  refreshParticipants,
} from "./participant-access";
import { handleSttChannel } from "./stt-forwarding";

beforeEach(resetSessions);

function connect(
  userId = "user",
  sessionId = "room",
  role: "host" | "participant" = "participant"
) {
  const sent: unknown[] = [];
  const closed: (number | undefined)[] = [];
  const socket: RealtimeSocket = {
    data: {
      userId,
      sessionId,
      role,
      connectedAt: 1,
      lastFrameTs: 0,
      name: "",
      orgId: "org",
    },
    send(message) {
      sent.push(message);
    },
    close(code) {
      closed.push(code);
    },
  };
  addConnection(sessionId, socket);
  return { sent, closed };
}
const channel = "meeting.membership_changed.room";
const payload = JSON.stringify({ sessionId: "room", userId: "user" });
const viewer = { userId: "user", role: "PARTICIPANT" as const, orgId: "org" };

function activity(room = "room") {
  for (const kind of [
    "utterance",
    "speaker_identity_guessed",
    "ledger",
    "topic",
  ]) {
    meeting(`meeting.${kind}.${room}`, kind);
  }
  handleSttChannel(`meeting.stt.partial.${room}`, "partial");
  handleSttChannel(`meeting.stt.final.${room}`, "final");
  sendToUser(room, "user", "direct");
}

test("a revoked participant gets no room outputs while checking or after close", async () => {
  const old = connect();
  const host = connect("host", "room", "host");
  const peer = connect("peer");
  const other = connect("user", "other");
  let reads = 0;
  const task = handleMembershipChange(channel, payload, (id) => {
    reads++;
    expect(id).toBe("room");
    return Promise.resolve([]);
  });
  activity();
  await task;
  activity();
  activity("other");
  expect(old.sent).toEqual([]);
  expect(old.closed).toEqual([1008]);
  expect(host.sent).toHaveLength(12);
  expect(peer.sent).toHaveLength(12);
  expect(other.sent).toHaveLength(7);
  expect(reads).toBe(1);
});

test("bad invalidations and host events touch neither sockets nor the database", async () => {
  const one = connect();
  const host = connect("host", "room", "host");
  let reads = 0;
  for (const data of [
    "{",
    "null",
    "[]",
    '{"sessionId":"room","userId":7}',
    '{"sessionId":"other","userId":"user"}',
    '{"sessionId":"room","userId":"user","text":"x"}',
    '{"sessionId":"room","userId":"host"}',
  ]) {
    await handleMembershipChange(channel, data, () => {
      reads++;
      return Promise.resolve([]);
    });
  }
  await handleMembershipChange(`${channel}.extra`, payload, () => {
    reads++;
    return Promise.resolve([]);
  });
  activity();
  expect([reads, one.closed, host.closed]).toEqual([0, [], []]);
  expect(one.sent).toHaveLength(7);
  expect(host.sent).toHaveLength(6);
});

test("a delayed removal never closes a replacement socket or a re-invited participant", async () => {
  const before = connect();
  const wait = Promise.withResolvers<void>();
  const task = handleMembershipChange(channel, payload, async () => {
    await wait.promise;
    return [];
  });
  const after = connect();
  wait.resolve();
  await task;
  await handleMembershipChange(channel, payload, () =>
    Promise.resolve([viewer])
  );
  activity();
  expect(before.sent).toEqual([]);
  expect([before.closed, after.closed]).toEqual([[], []]);
  expect(after.sent).toHaveLength(7);
});

test("a subscriber disconnect pauses participant outputs and rechecks one grant batch per room", async () => {
  const host = connect("host", "room", "host");
  const restored = connect();
  const lost = connect("lost");
  const transferred = connect("other-org");
  const demoted = connect("new-role");
  const other = connect("user", "another");
  pauseParticipants();
  activity();
  activity("another");
  expect(restored.sent).toEqual([]);
  expect(host.sent).toEqual([]);
  const reads: string[] = [];
  await refreshParticipants((id) => {
    reads.push(id);
    if (id === "another") {
      return Promise.resolve([]);
    }
    return Promise.resolve([
      viewer,
      { ...viewer, userId: "host", role: "HOST" as const },
      { ...viewer, userId: "other-org", orgId: "changed" },
      { ...viewer, userId: "new-role", role: "HOST" as const },
    ]);
  });
  activity();
  activity("another");
  expect(reads.sort()).toEqual(["another", "room"]);
  expect(host.sent).toHaveLength(6);
  expect(restored.sent).toHaveLength(7);
  for (const person of [lost, transferred, demoted, other]) {
    expect(person.closed).toEqual([1008]);
    expect(person.sent).toEqual([]);
  }
});

test("a failed recheck closes only the targeted participant and keeps delivery blocked", async () => {
  const one = connect();
  const peer = connect("peer");
  await handleMembershipChange(channel, payload, () =>
    Promise.reject(new Error("offline"))
  );
  activity();
  expect(one.closed).toEqual([1013]);
  expect(one.sent).toEqual([]);
  expect(peer.sent).toHaveLength(6);
});

test("an earlier allowed query cannot unpause a connection during a new disconnect", async () => {
  const one = connect();
  const wait = Promise.withResolvers<void>();
  const task = handleMembershipChange(channel, payload, async () => {
    await wait.promise;
    return [viewer];
  });
  pauseParticipants();
  wait.resolve();
  await task;
  activity();
  expect(one.sent).toEqual([]);
  await refreshParticipants(() => Promise.resolve([viewer]));
  activity();
  expect(one.sent).toHaveLength(7);
});
