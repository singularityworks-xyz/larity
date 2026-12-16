import { expect, test } from "bun:test";
import { SampleClock } from "./sample-clock";

test("late finals resolve against their own side of gaps and reconnects", () => {
  const clock = new SampleClock();
  clock.sentFrame(100, 512);
  clock.sentFrame(101, 512);
  clock.sentFrame(200, 512);
  expect(clock.seconds(0.064)).toBe(6.4);
  expect(clock.seconds(0.032)).toBe(3.232);
  const next = new SampleClock();
  next.sentFrame(201, 512);
  expect(next.seconds(0)).toBe(6.432);
});

test("the exclusive end before a gap belongs to the previous frame", () => {
  const clock = new SampleClock();
  for (const seq of [0, 1, 100]) {
    clock.sentFrame(seq, 512);
  }
  expect(clock.range(0.032, 0.032).duration).toBeCloseTo(0.032);
  expect(clock.range(0.064, 0.032).start).toBe(3.2);
  expect(clock.range(0.064, 0.032).duration).toBeCloseTo(0.032);
});
