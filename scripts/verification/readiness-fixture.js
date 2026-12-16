import { releaseId } from "../../infra/platform";

const digest = `sha256:${"a".repeat(64)}`;
export const fixtureEnv = {
  CONTROL_DIGEST: digest,
  REALTIME_DIGEST: digest,
  WORKERS_DIGEST: digest,
  APPROVED_COHORT_SECONDS: "300",
  APPROVED_USD_PER_MEETING_HOUR: "2",
};
export function passingFixture(capacity = 5) {
  const metrics = () => ({
    positives: { policy: 100, risk: 100, contradiction: 100, commitment: 100 },
    negativeHours: 30,
    rendered: 400,
    correct: 380,
    timely: 360,
    timelyByCategory: {
      policy: 90,
      risk: 90,
      contradiction: 90,
      commitment: 90,
    },
    p50Ms: 800,
    p95Ms: 1500,
    wrongRecipients: 0,
  });
  return {
    release: releaseId(fixtureEnv),
    artifactSha256: "b".repeat(64),
    region: "asia-south1",
    capacity,
    verified: {
      windows: true,
      linux: true,
      macos: true,
      signatures: true,
      regionalFailover: true,
      restore: true,
      rollback: true,
      providerQuota: true,
      blindedHoldout: true,
      desktopRender: true,
      billingReconciled: true,
    },
    languages: { en: metrics(), hi: metrics(), hinglish: metrics() },
    availability: 0.999,
    maxPurgeSeconds: 10_800,
    lostEdits: 0,
    lostAudio: 0,
    wrongRecipients: 0,
    unreportedGaps: 0,
    overdueJobs: 0,
    soak: {
      meetings: 100,
      sockets: 1500,
      seconds: 14_400,
      failures: 0,
      overloadRecovered: true,
    },
    sustainedSeconds: 3600,
    realMeetingHours: capacity,
    totalUsd: capacity * 2,
    realConcurrentMeetings: capacity,
    realConcurrentUsers: capacity * 15,
  };
}
