import { expect, mock, test } from "bun:test";
import { AlertPublisher, sessionAlertPublisher } from "./publisher";
import type { Alert } from "./types";

test("shadow mode supplies no alert transport for decisions, recovery or withdrawals", () => {
  const get = mock(() => {
    throw new Error("shadow delivery");
  });
  expect(sessionAlertPublisher("shadow", get)).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
});

test("both delivery modes pass the actual session to the publisher for alerts and withdrawals", async () => {
  const redis = { publish: mock(() => Promise.resolve(1)) };
  const alert = {
    id: "test",
    category: "policy_violation",
    routing: "shared",
  } as Alert;
  for (const mode of ["baseline", "grouped"]) {
    const get = mock(
      (sessionId: string) => new AlertPublisher({ redis, sessionId })
    );
    const publisher = sessionAlertPublisher(mode, get);
    expect(publisher).toBeDefined();
    await publisher?.publish("room", alert);
    await publisher?.retract("room", alert);
    expect(get.mock.calls).toEqual([["room"], ["room"]]);
  }
  expect(redis.publish).toHaveBeenCalledTimes(4);
});

test("an incomplete delivery does not report an absent Redis subscriber", async () => {
  const publisher = new AlertPublisher({
    sessionId: "room",
    redis: {
      publish: () => Promise.reject(new Error("receipt timed out")),
    },
  });
  await expect(
    publisher.retract({
      id: "warning",
      category: "policy_violation",
      routing: "shared",
    } as Alert)
  ).rejects.toThrow("Alert delivery incomplete");
});
