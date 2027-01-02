import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  addConnection,
  broadcast,
  __test_only_reset as resetSessions,
} from "../../sessions/session";
import type { RealtimeSocket } from "../../transport/types";
import { createMembershipSweep } from "./membership-sweep";
import {
  acceptsInput,
  confirmConnection,
  handleMembershipChange,
} from "./participant-access";
import {
  ensureSessionSubscription,
  __test_only_subscriptionEvents as events,
  __test_only_resetSubscriptions as reset,
  type SubscriptionClient,
  sessionSubscribed,
  __test_only_setSubscriptionClient as setClient,
  subscribeSession,
  unsubscribeSession,
} from "./subscriber";

const ok = () => Promise.resolve(1);
const failure = () => Promise.reject(new Error("subscription lost"));
function client(overrides: Partial<SubscriptionClient> = {}) {
  return {
    subscribe: ok,
    psubscribe: ok,
    unsubscribe: ok,
    punsubscribe: ok,
    ...overrides,
  };
}
function viewer(id = "s", role: "participant" | "host" = "participant") {
  const sent: unknown[] = [];
  const closed: (number | undefined)[] = [];
  const ws: RealtimeSocket = {
    data: {
      userId: role,
      sessionId: id,
      role,
      orgId: "o",
      name: "",
      connectedAt: 1,
      lastFrameTs: 0,
    },
    send: (value) => sent.push(value),
    close: (code) => closed.push(code),
  };
  addConnection(id, ws);
  return { ws, sent, closed };
}
const grants = () =>
  Promise.resolve([
    { userId: "participant", orgId: "o", role: "PARTICIPANT" as const },
    { userId: "host", orgId: "o", role: "HOST" as const },
  ]);
beforeEach(() => {
  reset();
  resetSessions();
});
afterEach(() => {
  reset();
  resetSessions();
});

test("missing, rejected or zero Redis acknowledgements cannot start a socket", async () => {
  for (const configuration of [
    null,
    client({ subscribe: failure }),
    client({ psubscribe: failure }),
    client({ subscribe: () => Promise.resolve(0) }),
    client({ psubscribe: () => Promise.resolve(null) }),
  ]) {
    reset();
    resetSessions();
    setClient(configuration);
    const person = viewer();
    const allowed = await ensureSessionSubscription("s");
    await confirmConnection(person.ws, subscribeSession("s"), grants);
    broadcast("s", "forbidden");
    expect(allowed).toBe(false);
    expect(sessionSubscribed("s")).toBe(false);
    expect(person.sent).toEqual([]);
    expect(person.closed).toEqual([1013]);
  }
});

test("a reconnect must receive fresh channel and pattern acknowledgements before checking the roster", async () => {
  let channels = 0;
  let patterns = 0;
  const ack = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const person = viewer();
  const host = viewer("s", "host");
  setClient(
    client({
      subscribe: () => Promise.resolve(++channels),
      psubscribe: async () => {
        if (++patterns === 2) {
          pending.resolve();
          await ack.promise;
        }
        return 1;
      },
    })
  );
  await subscribeSession("s");
  events.lost();
  expect(sessionSubscribed("s")).toBe(false);
  expect(acceptsInput(host.ws.data)).toBe(true);
  let reads = 0;
  const reconnect = events.ready(() => {
    reads++;
    return grants();
  });
  await pending.promise;
  await handleMembershipChange(
    "meeting.membership_changed.s",
    JSON.stringify({ sessionId: "s", userId: "participant" }),
    grants
  );
  broadcast("s", "before proof");
  expect([person.sent, host.sent]).toEqual([[], []]);
  expect(reads).toBe(0);
  ack.resolve();
  await reconnect;
  broadcast("s", "after confirmation");
  expect([person.sent, host.sent]).toEqual([
    ["after confirmation"],
    ["after confirmation"],
  ]);
  expect([channels, patterns, reads]).toEqual([2, 2, 1]);
});

test("a failed recovery closes the affected room without releasing stale grants or affecting another", async () => {
  let reconnect = false;
  setClient(
    client({
      psubscribe: (pattern) =>
        reconnect && pattern.includes(".s.") ? failure() : ok(),
    })
  );
  const broken = viewer();
  const healthy = viewer("other");
  await Promise.all([subscribeSession("s"), subscribeSession("other")]);
  events.lost();
  reconnect = true;
  await events.ready(grants);
  broadcast("s", "blocked");
  broadcast("other", "healthy");
  expect(broken.sent).toEqual([]);
  expect(broken.closed).toEqual([1013]);
  expect(healthy.sent).toEqual(["healthy"]);
  expect([sessionSubscribed("s"), sessionSubscribed("other")]).toEqual([
    false,
    true,
  ]);
});

test("a prior transport's late acknowledgement cannot establish a new subscription", async () => {
  const person = viewer();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  setClient(
    client({
      psubscribe: async () => {
        if (++calls === 1) {
          started.resolve();
          await release.promise;
          return 1;
        }
        throw new Error("offline");
      },
    })
  );
  const initial = subscribeSession("s");
  await started.promise;
  events.lost();
  const reconnect = events.ready(grants);
  release.resolve();
  await expect(initial).rejects.toThrow();
  await reconnect;
  expect(sessionSubscribed("s")).toBe(false);
  expect(person.closed).toEqual([1013]);
});

test("late roster results cannot undo a second disconnect", async () => {
  const person = viewer();
  setClient(client());
  await subscribeSession("s");
  events.lost();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const first = events.ready(async () => {
    started.resolve();
    await release.promise;
    return grants();
  });
  await started.promise;
  events.lost();
  release.resolve();
  await first;
  broadcast("s", "old");
  expect(person.sent).toEqual([]);
  await events.ready(() => Promise.resolve([]));
  expect(person.closed).toEqual([1008]);
});

test("abandoned upgrades clean up while attached rooms stay subscribed", async () => {
  let removed = 0;
  setClient(client({ unsubscribe: () => Promise.resolve(++removed) }));
  expect(await ensureSessionSubscription("s", 50, 10)).toBe(true);
  expect(await ensureSessionSubscription("other", 50, 10)).toBe(true);
  viewer("other");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect([sessionSubscribed("s"), sessionSubscribed("other"), removed]).toEqual(
    [false, true, 1]
  );
  await unsubscribeSession("other");
});

test("an abandoned upgrade timer cannot tear down a subsequent admission", async () => {
  setClient(client());
  expect(await ensureSessionSubscription("s", 50, 10)).toBe(true);
  await unsubscribeSession("s");
  expect(await ensureSessionSubscription("s", 50, 200)).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(sessionSubscribed("s")).toBe(true);
});

test("the fallback can still eject a removed host during a sustained Redis outage without releasing other outputs", async () => {
  setClient(client());
  const host = viewer("s", "host");
  const speaker = viewer();
  await subscribeSession("s");
  events.lost();
  const tick = createMembershipSweep(() =>
    Promise.resolve([
      {
        sessionId: "s",
        orgId: "o",
        roles: { participant: "PARTICIPANT" as const },
      },
    ])
  );
  await tick();
  broadcast("s", "still waiting");
  expect([host.sent, speaker.sent]).toEqual([[], []]);
  expect(host.closed).toEqual([1008]);
  expect(acceptsInput(host.ws.data)).toBe(false);
  await events.ready(grants);
  broadcast("s", "after reconnect");
  expect(speaker.sent).toEqual(["after reconnect"]);
  expect(host.sent).toEqual([]);
});
