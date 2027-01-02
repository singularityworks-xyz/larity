// Synthetic evidence for negative tests and disposable rollback rehearsals only.
import { alertPriority, personalCategory } from "@larity/contracts/alerts";
import { releaseId } from "../../../infra/platform";
import { fixtureEnv, passingFixture } from "../readiness-fixture.js";
import { reference } from "./english.js";
import { labelsDigest } from "./holdout.js";
import { syntheticMeetings } from "./holdout-fixture.js";
import { collectRoomIntegrity } from "./load-integrity";
import { redactLoadStages } from "./load-stages";
import { workloadDigest } from "./workload.js";

export function simulateArtifacts(room) {
  const { session, tenantId, canary } = room;
  const scope = { session, tenantId };
  const turns = room.samples.flatMap((s) => s.turns);
  room.integrity = collectRoomIntegrity({
    ...scope,
    recordedSha256: room.sourceSha256,
    turns: turns.map((t) => ({ ...scope, ...t, text: "fixture turn" })),
    displays: room.samples.flatMap((s) =>
      s.renders.map((d) => ({ ...scope, ...d, text: "fixture display" }))
    ),
    requests: turns
      .filter((t) => t.state !== "filtered")
      .map((t) => ({
        ...scope,
        providerId: JSON.stringify([session, t.id]),
        turnIds: [t.id],
        text: canary,
      })),
    summary: { ...scope, text: "fixture summary" },
  });
}
export function freezeSyntheticWorkload(report) {
  const en = report.languages.en;
  for (const room of en.rooms) {
    simulateArtifacts(room);
  }
  en.labelsSha256 = workloadDigest(en.rooms);
  en.referenceLabelsSha256 = en.labelsSha256;
}
export const groupedFixtureEnv = {
  ...fixtureEnv,
  APPROVED_USD_PER_MEETING_HOUR: "",
  LIVE_ALERT_MODE: "grouped",
  DEEPGRAM_STREAM_LANGUAGE: "en",
  LIVE_AI_PROVIDER: "meta",
};
function syntheticRoom(n, billing) {
  const session = `test-${n}`;
  const authorizedViewers = [
    "speaker",
    "teammate",
    ...Array.from({ length: 13 }, (_, i) => `viewer-${i + 2}`),
  ];
  const turns = [];
  const expected = Object.keys(alertPriority).flatMap(
    (category, index, all) => {
      // Keep fixtures small while exercising all categories in the first room.
      if (n && index && index !== all.length - 1) {
        return [];
      }
      const speechEndMs = 3000 + index * 300_000;
      const turnId = `t${index}`;
      turns.push({
        id: turnId,
        speakerId: "speaker",
        channel: 0,
        startMs: speechEndMs - 2000,
        endMs: speechEndMs + 500,
        state: "complete",
      });
      return (personalCategory(category) ? ["speaker"] : authorizedViewers).map(
        (recipient) => ({
          category,
          recipient,
          turnId,
          claim: `c${index}`,
          alertId: index === 0 ? `${session}-c0` : undefined,
          speechEndMs,
          critical: index === 0,
          severity: index === 0 ? "critical" : "high",
          evidenceId: `source-${index}`,
          usefulUntilMs: speechEndMs + 10_000,
          ruleId: index === 0 ? "rule" : undefined,
        })
      );
    }
  );
  const renders = expected.map((r) => ({
    ...r,
    session,
    id: `${session}-${r.claim}`,
    reasonBox: { width: 180, height: 36, visibleWidth: 180, visibleHeight: 36 },
    renderedMs: r.speechEndMs + 1400,
  }));
  turns.push({
    id: "edit",
    speakerId: "speaker",
    channel: 0,
    startMs: 7000,
    endMs: 9300,
    state: "complete",
  });
  const withdrawn = renders
    .filter(({ claim }) => claim === "c0")
    .map(({ id, recipient }) => ({
      id,
      recipient,
      turnId: "edit",
      speechEndMs: 9000,
    }));
  return {
    session,
    authorizedViewers,
    tenantId: `tenant-${n % 10}`,
    canary: `larity_probe_${(n + 1).toString(16).padStart(32, "0")}`,
    sourceSha256: (n + 1).toString(16).padStart(64, "0"),
    startMs: 60_000,
    endMs: 3_660_000,
    samples: [
      {
        session,
        id: "mixed",
        turns,
        expected,
        renders,
        expectedWithdrawals: withdrawn,
        withdrawals: withdrawn.map(({ id, recipient, turnId }) => ({
          session,
          id,
          recipient,
          turnId,
          withdrawnMs: 9400,
        })),
        errors: [],
        charges: Object.entries(billing).map(([kind, amount]) => ({
          id: `${session}-${kind}`,
          kind,
          usd: amount / 100,
        })),
        evaluations: turns.length,
        accounted: turns.length,
        missingRenderTimes: 0,
      },
    ],
  };
}
export function simulatedProofForTests(capacity = 5) {
  const report = passingFixture(capacity);
  report.release = releaseId(groupedFixtureEnv);
  report.realMeetingHours = 100;
  report.realConcurrentMeetings = 100;
  report.realConcurrentUsers = 1500;

  // Four hours with one 32 ms audio frame per channel per meeting.
  Object.assign(report.soak, {
    profile: "loopback-stub-speech",
    transport: "grouped-receipts",
    elapsedMs: 14_400_010,
    audioFrames: 90_000_000,
    segments: 703_200,
    logicalPcmBytes: 92_160_000_000,
    replay: { objects: 703_200, bytes: 92_160_000_000 },
    vad: 10_548_000,
    sharedDeliveries: 10_548_000,
    deliveries: 704_600,
    receipts: 11_252_600,
    skippedReceipt: false,
    retryPackets: 0,
    receiptTimeouts: 0,
    receiptFailures: 0,
    delayedChecks: 0,
    withheld: 0,
    timeouts: 0,
    drainMs: 50,
    maxLagMs: 30,
    publishToPersonalSocketP50Ms: 14,
    publishToPersonalSocketP95Ms: 42,
  });
  report.totalUsd = 129;
  report.billing = {
    transcription: 85,
    decision: 12,
    classifier: 19,
    embeddings: 1,
    retries: 0,
    recovery: 1,
    infrastructure: 11,
  };
  const meetings = syntheticMeetings();
  report.languages = {
    en: {
      holdout: { meetings, labelsSha256: labelsDigest(meetings) },
      alertProfile: {
        evidence: false,
        paired: false,
        dualUrgent: false,
        commercialCues: false,
        transitions: false,
      },
      model: reference.model,
      stt: reference.stt,
      reference: reference.commit,
      profile: "provider-backed",
      loadStages: redactLoadStages(syntheticStages()),
      embeddingMode: "provider",
      clock: "last-word-to-desktop",
      rooms: Array.from({ length: 100 }, (_, i) =>
        syntheticRoom(i, report.billing)
      ),
    },
  };
  freezeSyntheticWorkload(report);
  return report;
}

export function syntheticStages() {
  return [1, 10, 25, 50, 101, 100].map((count, index) => {
    const startMs = index * 15_000 + (index >= 4 ? 3_600_000 : 0);
    return {
      phase: ["ramp", "ramp", "ramp", "ramp", "overload", "recovery"][index],
      denied: [],
      unaccounted: 0,
      unresolved: 0,
      leaks: 0,
      duplicates: 0,
      rooms: Array.from({ length: count }, (_, i) => ({
        session: `probe-${i}`,
        startMs,
        endMs: startMs + 15_000,
        submittedMs: startMs + 20,
        state: "complete",
        completedMs: startMs + 1000,
        providerId: ["fixture", index, i].join("-"),
      })),
    };
  });
}
