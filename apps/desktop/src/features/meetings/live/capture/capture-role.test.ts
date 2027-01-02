import { expect, test } from "bun:test";
import { captureRole } from "./use-audio-capture";

test("host capture honors the sources selected at setup", () => {
  expect(captureRole("host", true, true)).toBe("host");
  expect(captureRole("host", true, false)).toBe("host-mic");
  expect(captureRole("host", false, true)).toBe("host-system");
  expect(() => captureRole("host", false, false)).toThrow();
});
test("host settings never enable participant loopback", () => {
  expect(captureRole("participant", true, true)).toBe("participant");
  expect(captureRole("participant", false, true)).toBe("participant");
});
