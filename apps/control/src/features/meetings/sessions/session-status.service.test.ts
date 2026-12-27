import { describe, expect, mock, test } from "bun:test";
import { getSessionStatus, isValidSession } from "./session-status.service";

function sessionReader(record: Record<string, string>) {
  return {
    hgetall: () => Promise.resolve(record),
    sismember: mock(() => Promise.resolve(1)),
  };
}

describe("session status and authorization", () => {
  test("rejects missing or incomplete session records", async () => {
    const reader = sessionReader({ sessionId: "session" });
    expect(await getSessionStatus("session", "host", reader)).toBeNull();
    expect(await isValidSession("session", undefined, undefined, reader)).toBe(
      false
    );
  });

  test("an incomplete hash and cached participant set cannot confer access", async () => {
    const reader = sessionReader({ userId: "host" });
    expect(await isValidSession("session", "host", "host", reader)).toBe(false);
    expect(
      await isValidSession("session", "guest", "participant", reader)
    ).toBe(false);
    expect(await isValidSession("session", "host", undefined, reader)).toBe(
      false
    );
    expect(reader.sismember).not.toHaveBeenCalled();
  });
});
