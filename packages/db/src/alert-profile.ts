// Shared by release generation and every server that reads or writes a lease.
// Inputs come from the deployment environment, never meeting metadata.
type Settings = Readonly<Record<string, string | undefined>>;
const release = /^[a-f0-9]{64}$/;
function enabled(env: Settings, key: string) {
  const value = env[key];
  if (value !== undefined && value !== "false" && value !== "true") {
    throw new Error(`Invalid alert setting ${key}`);
  }
  return value === "true";
}
export function alertProfile(env: Settings) {
  const profile = {
    evidence: enabled(env, "LIVE_ALERT_EVIDENCE"),
    paired: enabled(env, "LIVE_ALERT_PAIRED"),
    dualUrgent: enabled(env, "LIVE_ALERT_DUAL_URGENT"),
    commercialCues: enabled(env, "DEEPGRAM_COMMERCIAL_CUES"),
    transitions:
      env.LIVE_ALERT_MODE === "grouped" &&
      enabled(env, "DEEPGRAM_CUE_ENDPOINTS"),
  };
  if (profile.paired && !profile.evidence) {
    throw new Error("Paired alerts require word evidence");
  }
  if (
    Object.values(profile).some(Boolean) &&
    (env.LIVE_ALERT_MODE !== "grouped" ||
      env.DEEPGRAM_STREAM_LANGUAGE !== "en" ||
      env.LIVE_AI_PROVIDER !== "meta")
  ) {
    throw new Error("Alert switches require grouped English with Meta");
  }
  return Object.freeze(profile);
}

export function alertSwitches(env: Settings) {
  const profile = alertProfile(env);
  return {
    LIVE_ALERT_EVIDENCE: String(profile.evidence),
    LIVE_ALERT_PAIRED: String(profile.paired),
    LIVE_ALERT_DUAL_URGENT: String(profile.dualUrgent),
    DEEPGRAM_COMMERCIAL_CUES: String(profile.commercialCues),
  };
}
export function resolveAlertContract(env: Settings) {
  const mode = env.LIVE_ALERT_MODE || "baseline";
  if (mode !== "baseline" && mode !== "shadow" && mode !== "grouped") {
    throw new Error("Unknown alert contract");
  }
  const profile = alertProfile(env);
  const id = env.LARITY_RELEASE;
  if (mode === "grouped" && id && release.test(id)) {
    const { evidence, paired, dualUrgent, commercialCues, transitions } =
      profile;
    const bits = [evidence, paired, dualUrgent, commercialCues, transitions]
      .map(Number)
      .join("");
    return { profile, version: `grouped-v2:${bits}:${id}` };
  }
  if (
    mode === "grouped" &&
    (env.NODE_ENV === "production" ||
      profile.evidence ||
      profile.dualUrgent ||
      profile.commercialCues)
  ) {
    throw new Error("A grouped alert deployment needs its release ID");
  }
  return { profile, version: `${mode}-v1` };
}
