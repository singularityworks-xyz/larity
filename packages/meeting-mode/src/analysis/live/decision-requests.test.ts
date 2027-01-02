import { expect, test } from "bun:test";
import { DecisionRequests } from "./decision-requests";

function throttle(ms: number) {
  return Object.assign(new Error("busy"), {
    status: 429,
    headers: new Headers({ "retry-after-ms": String(ms) }),
  });
}
const signal = new AbortController().signal;

async function paused(ms: number) {
  const requests = new DecisionRequests();
  const error = throttle(ms);
  await expect(
    requests.run(
      () => Promise.reject(error),
      signal,
      performance.now() + 3500,
      false
    )
  ).rejects.toBe(error);
  return requests;
}

test("a fresh urgent job can use the end of a short pause before its first attempt", async () => {
  const requests = await paused(100);
  const started = performance.now();
  const calls: number[] = [];
  const result = await requests.run(
    () => {
      calls.push(requests.cooldownMs());
      return Promise.resolve("ok");
    },
    signal,
    started + 3500,
    true,
    started + 500
  );
  expect(result).toBe("ok");
  expect(calls).toEqual([0]);
});

test("ordinary work, stale jobs and insufficient decision budgets cannot queue behind a pause", async () => {
  const requests = await paused(300);
  const start = performance.now();
  for (const [urgent, wait, deadline] of [
    [false, 500, 3500],
    [true, 10, 3500],
    [true, 500, 1100],
    [true, undefined, 3500],
  ] as const) {
    await expect(
      requests.run(
        () => Promise.resolve("unexpected"),
        signal,
        start + deadline,
        urgent,
        wait === undefined ? undefined : start + wait
      )
    ).rejects.toThrow("cooling down");
  }
});

test("a later provider refusal cannot be bypassed by a sleeping urgent job", async () => {
  const requests = new DecisionRequests();
  const held = Promise.withResolvers<void>();
  const now = performance.now();
  const second = requests
    .run(() => held.promise, signal, now + 3500, false)
    .catch(() => undefined);
  await requests
    .run(() => Promise.reject(throttle(100)), signal, now + 3500, false)
    .catch(() => undefined);
  const attempt = requests.run(
    () => Promise.resolve("unexpected"),
    signal,
    now + 3500,
    true,
    now + 500
  );
  held.reject(throttle(5000));
  await second;
  await expect(attempt).rejects.toThrow("cooling down");
});

test("closing an urgent job during the initial pause cancels dispatch", async () => {
  const requests = await paused(150);
  const controller = new AbortController();
  const start = performance.now();
  const pending = requests.run(
    () => Promise.resolve("unexpected"),
    controller.signal,
    start + 3500,
    true,
    start + 500
  );
  controller.abort(new Error("closed"));
  await expect(pending).rejects.toThrow("closed");
});
