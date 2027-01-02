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

test("unselected meetings never accept an injected layout from an alert", async () => {
  const messages: string[] = [];
  const publisher = new AlertPublisher({
    sessionId: "ordinary",
    redis: {
      publish: (_key, message) => {
        messages.push(message);
        return Promise.resolve(1);
      },
    },
  });
  const alert = {
    id: "injected",
    category: "policy_violation",
    routing: "shared",
    claimIndex: 0,
    dualUrgent: true,
  } as unknown as Alert;
  await publisher.publish(alert);
  await publisher.retract(alert);
  expect(messages.map((m) => JSON.parse(m))).toEqual([
    expect.objectContaining({ grouped: true }),
    { type: "alert_retracted", id: "injected" },
  ]);
  expect(JSON.parse(messages[0] ?? "{}")).not.toHaveProperty("dualUrgent");
});

test("disputed attribution prevents publication of coaching to the retained account", async () => {
  const redis = { publish: mock(() => Promise.resolve(1)) };
  const publisher = new AlertPublisher({ sessionId: "room", redis });
  const alert = {
    id: "private",
    category: "self_contradiction",
    routing: "personal",
    targetUserId: "ada",
    speaker: { type: "TEAM", userId: "ada", confidence: 1, nameDisputed: true },
  } as Alert;
  await expect(publisher.publish(alert)).rejects.toThrow();
  expect(redis.publish).not.toHaveBeenCalled();
});
