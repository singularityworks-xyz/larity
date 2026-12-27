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

test("upload bursts yield between groups without delaying the first writes or skipping the queue on error", async () => {
  const writes = new RecordingWrites(8, "fixture.upload", {
    count: 4,
    intervalMs: 12,
  });
  const order: number[] = [];
  const results = Promise.allSettled(
    Array.from({ length: 9 }, (_, id) =>
      writes.run(() => {
        order.push(id);
        return id === 2
          ? Promise.reject(new Error("aborted"))
          : Promise.resolve(id);
      })
    )
  );
  const immediate = [...order];
  await Promise.resolve();
  const afterCompletion = [...order];
  const completed = await results;
  expect(immediate).toEqual([0, 1, 2, 3]);
  expect(afterCompletion).toEqual(immediate);
  expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  expect(completed[2]?.status).toBe("rejected");
  expect(completed[8]).toEqual({ status: "fulfilled", value: 8 });
});
