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
