import { expect, test } from "bun:test";
import { matchesAdmission } from "./admission";

const endpoint = "wss://live.example.invalid";
const state = {
  role: "host" as const,
  meetingId: "M",
  websocketUrl: `${endpoint}/?sessionId=S&role=host&userId=U&ticket=fixture`,
};
const status = {
  sessionId: "S",
  meetingId: "M",
  status: "active",
  startedAt: 1,
  duration: 10,
  utteranceCount: 0,
};
test("only the expected user, endpoint, meeting and live session can mount capture", () => {
  expect(matchesAdmission(state, status, "U", endpoint)).toBe(true);
  expect(matchesAdmission(state, status, "V", endpoint)).toBe(false);
  expect(matchesAdmission(state, status, "U", "wss://other.invalid")).toBe(
    false
  );
  for (const override of [
    { status: "ending" },
    { sessionId: "M" },
    { meetingId: "S" },
    { status: "paused" },
  ]) {
    expect(
      matchesAdmission(state, { ...status, ...override }, "U", endpoint)
    ).toBe(false);
  }
  expect(
    matchesAdmission({ ...state, role: "participant" }, status, "U", endpoint)
  ).toBe(false);
  expect(
    matchesAdmission(
      { ...state, websocketUrl: endpoint },
      status,
      "U",
      endpoint
    )
  ).toBe(false);
  expect(matchesAdmission(null, status, "U", endpoint)).toBe(false);
});
