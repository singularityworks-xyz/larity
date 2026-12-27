import { expect, test } from "bun:test";
import { RecordingWrites } from "./recording-writes";

test("a synchronized recording flush preserves order and progress while leaving room for alert reads", async () => {
  const writes = new RecordingWrites(8);
  let running = 0,
    peak = 0;
  const order: number[] = [];
  const results = await Promise.all(
    Array.from({ length: 200 }, (_, id) =>
      writes.run(async () => {
        order.push(id);
        running++;
        peak = Math.max(peak, running);
        await Promise.resolve();
        running--;
        return id;
      })
    )
  );
  expect(peak).toBe(8);
  expect(running).toBe(0);
  expect(results).toEqual(Array.from({ length: 200 }, (_, i) => i));
  expect(order).toEqual(results);
});
test("a failed recording does not consume a slot or let new arrivals jump the queue", async () => {
  const writes = new RecordingWrites(1);
  const order: string[] = [];
  const first = writes.run(() => Promise.reject(new Error("write failed")));
  const second = writes.run(() => Promise.resolve(order.push("queued")));
  const third = first.catch(() =>
    writes.run(() => Promise.resolve(order.push("later")))
  );
  await Promise.all([second, third]);
  expect(order).toEqual(["queued", "later"]);
  await expect(writes.run(() => Promise.resolve(4))).resolves.toBe(4);
});
