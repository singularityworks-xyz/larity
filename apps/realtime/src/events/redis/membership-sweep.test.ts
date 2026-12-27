import { beforeEach, expect, test } from "bun:test";
import { getMetricsSnapshot, resetMetrics } from "@larity/stt/metrics";
import {
  addConnection,
  broadcast,
  removeConnection,
  __test_only_reset as reset,
} from "../../sessions/session";
import type { RealtimeSocket } from "../../transport/types";
import { createMembershipSweep } from "./membership-sweep";
import {
  acceptsInput,
  confirmConnection,
  handleMembershipChange,
} from "./participant-access";
import {
  __test_only_resetSubscriptions as resetSubscriptions,
  __test_only_setSubscriptionClient as setSubscriptionClient,
  subscribeSession,
} from "./subscriber";

beforeEach(reset);
const grant = {
  sessionId: "s",
  userId: "u",
  role: "PARTICIPANT" as const,
  orgId: "o",
};
const host = { ...grant, role: "HOST" as const, userId: "h" };

function socket(
  userId = "u",
  sessionId = "s",
  role: "host" | "participant" = "participant"
) {
  const sent: unknown[] = [];
  const closed: (number | undefined)[] = [];
  const ws: RealtimeSocket = {
    data: {
      connectedAt: 1,
      lastFrameTs: 0,
      name: "",
      orgId: "o",
      userId,
      sessionId,
      role,
    },
    close: (code) => closed.push(code),
    send: (value) => sent.push(value),
  };
  addConnection(sessionId, ws);
  return { ws, sent, closed };
}

test("no participant output can slip between validation and subscription", async () => {
  const one = socket();
  const pending = Promise.withResolvers<void>();
  let reads = 0;
  const check = confirmConnection(one.ws, pending.promise, () => {
    reads++;
    return Promise.resolve([]);
  });
  broadcast("s", "before subscription");
  expect(reads).toBe(0);
  pending.resolve();
  await check;
  broadcast("s", "revoked");
  expect(one.sent).toEqual([]);
  expect(one.closed).toEqual([1008]);
  expect(reads).toBe(1);
});

test("a verified admission releases its own socket while uninterrupted host capture continues", async () => {
  const one = socket();
  const mic = socket("h", "s", "host");
  const wait = Promise.withResolvers<void>();
  const load = () => Promise.resolve([grant, host]);
  const checks = [one, mic].map((s) =>
    confirmConnection(s.ws, wait.promise, load)
  );
  expect(acceptsInput(mic.ws.data)).toBe(true);
  expect(acceptsInput(one.ws.data)).toBe(false);
  broadcast("s", "while joining");
  wait.resolve();
  await Promise.all(checks);
  broadcast("s", "authorized");
  expect([one.sent, mic.sent]).toEqual([["authorized"], ["authorized"]]);
  expect(acceptsInput(one.ws.data)).toBe(true);
});

test("one sweep covers missed changes, host org loss and separate rooms", async () => {
  const lost = socket();
  const mic = socket("h", "s", "host");
  const other = socket("u", "b");
  const calls: string[][] = [];
  const tick = createMembershipSweep((ids: string[]) => {
    calls.push(ids.sort());
    return Promise.resolve([
      { sessionId: "s", orgId: "outside", roles: { h: "HOST" as const } },
      { sessionId: "b", orgId: "o", roles: { u: "PARTICIPANT" as const } },
    ]);
  });
  for (let i = 0; i < 100; i++) {
    broadcast("s", "normal", "partial");
  }
  expect(calls).toEqual([]);
  await tick();
  expect(calls).toEqual([["b", "s"]]);
  expect(lost.closed).toEqual([1008]);
  expect(mic.closed).toEqual([1008]);
  expect(acceptsInput(mic.ws.data)).toBe(false);
  expect(other.closed).toEqual([]);
  broadcast("s", "forbidden");
  broadcast("b", "permitted");
  expect(lost.sent).toHaveLength(100);
  expect(mic.sent).toHaveLength(100);
  expect(other.sent).toEqual(["permitted"]);
});

test("a delayed sweep cannot affect replacements or a more recent direct invalidation", async () => {
  const one = socket();
  const old = socket("v");
  const wait = Promise.withResolvers<void>();
  const tick = createMembershipSweep(async () => {
    await wait.promise;
    return [
      { sessionId: "s", orgId: "o", roles: { u: "PARTICIPANT" as const } },
    ];
  });
  const sweep = tick();
  removeConnection("s", "v", old.ws);
  const next = socket("v");
  await handleMembershipChange(
    "meeting.membership_changed.s",
    JSON.stringify({ sessionId: "s", userId: "u" }),
    () => Promise.resolve([])
  );
  wait.resolve();
  await sweep;
  broadcast("s", "verified");
  expect([one.sent, old.sent, next.sent]).toEqual([[], [], ["verified"]]);
  expect(next.closed).toEqual([]);
});

test("an unavailable sweep suspends output, leaves the mic active and resumes only on fresh authorization", async () => {
  const one = socket();
  const mic = socket("h", "s", "host");
  const wait = Promise.withResolvers<void>();
  let reads = 0;
  const tick = createMembershipSweep(async () => {
    if (++reads === 1) {
      await wait.promise;
      return [];
    }
    return [
      {
        sessionId: "s",
        orgId: "o",
        roles: { u: "PARTICIPANT" as const, h: "HOST" as const },
      },
    ];
  }, 10);
  await tick();
  broadcast("s", "unverified");
  await tick();
  expect(reads).toBe(1);
  expect([one.sent, mic.sent]).toEqual([[], []]);
  expect(acceptsInput(mic.ws.data)).toBe(true);
  wait.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect([one.closed, mic.closed]).toEqual([[], []]);
  await tick();
  broadcast("s", "restored");
  expect([one.sent, mic.sent]).toEqual([["restored"], ["restored"]]);
  expect(reads).toBe(2);
});

test("a simultaneous connection burst waits on one subscription and one authorization read per room", async () => {
  const noop = () => Promise.resolve(1);
  resetSubscriptions();
  setSubscriptionClient({
    subscribe: noop,
    psubscribe: noop,
    unsubscribe: noop,
    punsubscribe: noop,
  });
  const viewers = Array.from({ length: 15 }, (_, i) => ({
    ...grant,
    userId: String(i),
  }));
  const people = viewers.map((v) => socket(v.userId));
  let reads = 0;
  try {
    await Promise.all(
      people.map((p) =>
        confirmConnection(p.ws, subscribeSession("s"), () => {
          reads++;
          return Promise.resolve(viewers);
        })
      )
    );
    expect(reads).toBe(1);
    broadcast("s", "allowed");
    expect(people.every((p) => p.sent.length === 1)).toBe(true);
  } finally {
    resetSubscriptions();
  }
});

test("a stuck subscription cannot leave a pending check active indefinitely", async () => {
  const person = socket();
  const waiting = Promise.withResolvers<void>();
  const setup = confirmConnection(
    person.ws,
    waiting.promise,
    () => Promise.resolve([grant]),
    10
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  waiting.resolve();
  await setup;
  broadcast("s", "late");
  expect(person.closed).toEqual([1013]);
  expect(person.sent).toEqual([]);
});

test("an older missing roster cannot eject an authorized re-invitation", async () => {
  const one = socket();
  const wait = Promise.withResolvers<void>();
  const tick = createMembershipSweep(async () => {
    await wait.promise;
    return [];
  });
  const sweep = tick();
  await handleMembershipChange(
    "meeting.membership_changed.s",
    JSON.stringify({ sessionId: "s", userId: "u" }),
    () => Promise.resolve([grant])
  );
  wait.resolve();
  await sweep;
  broadcast("s", "restored");
  expect(one.sent).toEqual(["restored"]);
  expect(one.closed).toEqual([]);
});

test("a sweep that settles after its deadline before timers run cannot release stale access", async () => {
  const one = socket();
  const now = performance.now;
  let clock = 0;
  let delay = 501;
  const tick = createMembershipSweep(async () => {
    await Promise.resolve();
    clock += delay;
    return [
      { sessionId: "s", orgId: "o", roles: { u: "PARTICIPANT" as const } },
    ];
  });
  try {
    performance.now = () => clock;
    await tick();
    broadcast("s", "late");
    delay = 1;
    await tick();
    broadcast("s", "fresh");
    expect(one.sent).toEqual(["fresh"]);
  } finally {
    performance.now = now;
  }
});

test("a blocked event loop and a failed roster query leave distinct evidence", async () => {
  resetMetrics();
  socket();
  const clock = performance.now;
  let time = 20;
  let queryFails = true;
  const tick = createMembershipSweep(async () => {
    await Promise.resolve();
    if (queryFails) {
      throw new Error("roster unavailable");
    }
    time += 652;
    return [];
  });
  try {
    performance.now = () => time;
    await tick();
    queryFails = false;
    await tick();
    const { counters, histograms } = getMetricsSnapshot();
    expect(counters["realtime.membership_sweep_unavailable_total"]).toBe(2);
    expect(counters["realtime.membership_sweep_error_total"]).toBe(1);
    expect(counters["realtime.membership_sweep_timeout_total"]).toBe(1);
    expect(histograms["realtime.membership_sweep_ms"]?.max).toBe(652);
  } finally {
    performance.now = clock;
    resetMetrics();
  }
});
