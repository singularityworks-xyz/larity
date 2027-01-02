import { expect, test } from "bun:test";
import { resolveAlertContract } from "./alert-profile";

const env = {
  LIVE_ALERT_MODE: "grouped",
  DEEPGRAM_STREAM_LANGUAGE: "en",
  LIVE_AI_PROVIDER: "meta",
  NODE_ENV: "production",
  LARITY_RELEASE: "a".repeat(64),
};
test("changing a provider build or one server switch fences a takeover even inside grouped mode", () => {
  const previous = resolveAlertContract(env);
  expect(previous.version).toBe(`grouped-v2:00000:${env.LARITY_RELEASE}`);
  const settings = {
    ...env,
    LIVE_ALERT_EVIDENCE: "true",
    LIVE_ALERT_PAIRED: "true",
  };
  const candidate = resolveAlertContract(settings);
  expect(candidate.version).toBe(`grouped-v2:11000:${env.LARITY_RELEASE}`);
  expect(candidate.profile).toMatchObject({
    paired: true,
    evidence: true,
    dualUrgent: false,
    commercialCues: false,
  });
  expect(Object.isFrozen(candidate.profile)).toBe(true);
  settings.LIVE_ALERT_PAIRED = "false";
  expect(candidate.profile.paired).toBe(true);
  expect(resolveAlertContract(settings).version).not.toBe(candidate.version);
  expect(
    resolveAlertContract({ ...env, LARITY_RELEASE: "b".repeat(64) }).version
  ).not.toBe(previous.version);
  expect(
    resolveAlertContract({ ...env, DEEPGRAM_CUE_ENDPOINTS: "true" }).version
  ).not.toBe(previous.version);
});
test("a release profile rejects unsigned, unsupported and ambiguous selections", () => {
  const candidate = { ...env, LIVE_ALERT_DUAL_URGENT: "true" };
  for (const patch of [
    { LARITY_RELEASE: "fixture" },
    { LARITY_RELEASE: undefined },
    { LIVE_AI_PROVIDER: "gemini" },
    { DEEPGRAM_STREAM_LANGUAGE: "multi" },
    { LIVE_ALERT_MODE: "shadow" },
    { LIVE_ALERT_MODE: "baseline" },
    { LIVE_ALERT_EVIDENCE: "1" },
    { LIVE_ALERT_PAIRED: "true" },
  ]) {
    expect(() => resolveAlertContract({ ...candidate, ...patch })).toThrow();
  }
  expect(resolveAlertContract({}).version).toBe("baseline-v1");
  expect(
    resolveAlertContract({
      LIVE_ALERT_MODE: "grouped",
      LARITY_RELEASE: "fixture",
      NODE_ENV: "test",
    }).version
  ).toBe("grouped-v1");
});
