import { expect, test } from "bun:test";
import { localToIso, nextHour } from "./local-schedule";

test("next local hour rolls both date and time across New Year", () => {
  expect(nextHour(new Date(2026, 11, 31, 23, 30))).toEqual({
    date: "2027-01-01",
    time: "00:00",
  });
  expect(localToIso("2027-01-01T00:00")).toBe(
    new Date(2027, 0, 1).toISOString()
  );
  expect(() => localToIso("2027-02-29T15:00")).toThrow();
});
test("spring gap is rejected, fall overlap uses the earlier instant", () => {
  if (
    Intl.DateTimeFormat().resolvedOptions().timeZone === "America/Los_Angeles"
  ) {
    expect(() => localToIso("2026-03-08T02:30")).toThrow();
    expect(localToIso("2026-11-01T01:30")).toBe("2026-11-01T08:30:00.000Z");
  }
});
