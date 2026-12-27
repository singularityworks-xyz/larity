import { expect, test } from "bun:test";
import { LiveEvaluationScheduler } from "./live-scheduler";

test("backlog is bounded per meeting and draining retains the accepted work", async () => {
  const scheduler = new LiveEvaluationScheduler(2);
  const gate = Promise.withResolvers<void>();
  let finished = 0;
  const run = async () => {
    await gate.promise;
    finished++;
  };
  for (let i = 0; i < 18; i++) {
    expect(scheduler.enqueue("a", run)).toBe(true);
  }
  expect(scheduler.enqueue("a", run)).toBe(false);
  expect(scheduler.enqueue("b", () => Promise.resolve())).toBe(true);
  await scheduler.waitForIdle("b");
  expect(finished).toBe(0);
  gate.resolve();
  await scheduler.waitForIdle("a");
  expect(finished).toBe(18);
});

test("keeps fresh speech and corrections when overloaded, reporting all displaced work", async () => {
  const scheduler = new LiveEvaluationScheduler(1, 2);
  const gate = Promise.withResolvers<void>();
  const deferred: number[] = [];
  const ran: number[] = [];
  const add = (index: number, correction = false) =>
    scheduler.enqueue(
      "a",
      async () => {
        ran.push(index);
        await gate.promise;
      },
      {
        priority: correction ? "correction" : undefined,
        onDeferred: () => deferred.push(index),
      }
    );
  for (const [id, priority] of [
    [0, false],
    [1, false],
    [2, true],
    [3, false],
    [4, false],
  ] as const) {
    expect(add(id, priority)).toBe(true);
  }
  expect(deferred).toEqual([1, 3]);
  gate.resolve();
  await scheduler.waitForIdle("a");
  expect(ran).toEqual([0, 2, 4]);
});

test("closing resolves queued continuations and does not reuse an old session's permits", async () => {
  const scheduler = new LiveEvaluationScheduler(1);
  const gate = Promise.withResolvers<void>();
  let cancelled = 0;
  const submit = () =>
    scheduler.enqueue("a", async () => await gate.promise, {
      onDeferred: () => cancelled++,
    });
  submit();
  submit();
  await Promise.resolve();
  const old = scheduler.waitForIdle("a");
  scheduler.closeSession("a");
  expect(cancelled).toBe(1);
  scheduler.enqueue("a", async () => undefined);
  await scheduler.waitForIdle("a");
  gate.resolve();
  await old;
});

test("releasing permits twice does not oversubscribe and suspended follow-up work stays bounded", async () => {
  const scheduler = new LiveEvaluationScheduler(1);
  const hold = Promise.withResolvers<void>();
  let started = 0;
  let active = 0;
  let peak = 0;
  let accepted = 0;
  for (let i = 0; i < 100; i++) {
    if (
      scheduler.enqueue("s", async (release) => {
        started++;
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
        release();
        release();
        await hold.promise;
      })
    ) {
      accepted++;
    }
    await Promise.resolve();
  }
  expect(peak).toBe(1);
  expect(started).toBe(17);
  expect(accepted).toBe(33);
  hold.resolve();
  await scheduler.waitForIdle("s");
  expect(started).toBe(accepted);
});

test("never evicts a correction for a newer non-correction; expires stale work exactly once", async () => {
  const scheduler = new LiveEvaluationScheduler(1, 1);
  const held = Promise.withResolvers<void>();
  const reasons: string[] = [];
  const onDeferred = (reason: string) => reasons.push(reason);
  scheduler.enqueue("a", () => held.promise);
  scheduler.enqueue("a", async () => undefined, {
    onDeferred,
    priority: "correction",
  });
  expect(scheduler.enqueue("a", async () => undefined, { onDeferred })).toBe(
    false
  );
  held.resolve();
  await scheduler.waitForIdle("a");
  scheduler.enqueue("a", async () => undefined, { onDeferred, deadline: 0 });
  await scheduler.waitForIdle("a");
  expect(reasons).toEqual(["expired"]);
});

test("protects urgent speech, preserves arrival order, and gives explicit corrections the last slot", async () => {
  const scheduler = new LiveEvaluationScheduler(1, 2);
  const gate = Promise.withResolvers<void>();
  const deferred: number[] = [];
  const ran: number[] = [];
  const add = (id: number, priority?: "correction" | "risk") =>
    scheduler.enqueue(
      "room",
      async () => {
        ran.push(id);
        await gate.promise;
      },
      { priority, onDeferred: () => deferred.push(id) }
    );
  expect(add(0)).toBe(true);
  expect(add(1, "risk")).toBe(true);
  expect(add(2)).toBe(true);
  expect(add(3, "risk")).toBe(true);
  expect(add(4)).toBe(false);
  expect(add(5, "correction")).toBe(true);
  expect(add(6, "risk")).toBe(false);
  expect(deferred).toEqual([2, 1]);
  gate.resolve();
  await scheduler.waitForIdle("room");
  expect(ran).toEqual([0, 3, 5]);
});

function liveBurst() {
  const scheduler = new LiveEvaluationScheduler(2, 2);
  const waiting = Promise.withResolvers<void>();
  const started: number[] = [];
  const deferred: string[] = [];
  const add = (id: number, priority?: "risk" | "correction") =>
    scheduler.enqueue(
      "burst",
      async () => {
        started.push(id);
        await waiting.promise;
      },
      {
        deadline: performance.now() + (priority ? 1000 : 500),
        priority,
        onDeferred: (reason) => deferred.push(`${id}:${reason}`),
      }
    );
  const finish = async () => {
    waiting.resolve();
    await scheduler.waitForIdle("burst");
  };
  return { add, started, deferred, finish };
}

test("a five-turn burst gives an unstarted slot to urgent speech before both slots block", async () => {
  const burst = liveBurst();
  for (let i = 0; i < 5; i++) {
    expect(burst.add(i, i === 4 ? "risk" : undefined)).toBe(true);
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
  const active = [...burst.started];
  await burst.finish();
  expect(active).toEqual([3, 4]);
  expect(burst.deferred.toSorted()).toEqual([
    "0:preempted",
    "1:preempted",
    "2:overflow",
  ]);
  expect(burst.started).toEqual(active);
});

test("a later urgent job cannot cancel a running request or reverse two protected turns", async () => {
  const burst = liveBurst();
  expect(burst.add(0)).toBe(true);
  await Promise.resolve();
  expect(burst.add(1, "risk")).toBe(true);
  expect(burst.add(2, "correction")).toBe(true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const active = [...burst.started];
  await burst.finish();
  expect(active).toEqual([0, 1]);
  expect(burst.deferred).toEqual([]);
  expect(burst.started).toEqual([0, 1, 2]);
});
