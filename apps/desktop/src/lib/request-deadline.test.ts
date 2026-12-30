import { expect, test } from "bun:test";
import { requestDeadline } from "./request-deadline";

test("requests inherit cancellation before or during a call", () => {
  const parent = new AbortController();
  const active = requestDeadline(1000, parent.signal);
  expect(active.signal.aborted).toBe(false);
  parent.abort();
  const cancelled = requestDeadline(1000, parent.signal);
  expect(active.signal.aborted).toBe(true);
  expect(cancelled.signal.aborted).toBe(true);
  active.dispose();
  cancelled.dispose();
});

test("expiry only cancels an outstanding request", async () => {
  const parent = new AbortController();
  const active = requestDeadline(1, parent.signal);
  const finished = requestDeadline(1, parent.signal);
  finished.dispose();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(active.signal.aborted).toBe(true);
  expect(parent.signal.aborted).toBe(false);
  parent.abort();
  expect(finished.signal.aborted).toBe(false);
  active.dispose();
});
