// Synthetic evidence for negative tests and disposable rollback rehearsals only.
import { alertPriority, personalCategory } from "@larity/contracts/alerts";
import { releaseId } from "../../../infra/platform";
import { fixtureEnv, passingFixture } from "../readiness-fixture.js";
import { reference } from "./english.js";

export const groupedFixtureEnv = {
  ...fixtureEnv,
  APPROVED_USD_PER_MEETING_HOUR: "",
  LIVE_ALERT_MODE: "grouped",
  DEEPGRAM_STREAM_LANGUAGE: "en",
  LIVE_AI_PROVIDER: "meta",
};
function syntheticRoom(n) {
  const session = `test-${n}`;
  const expected = Object.keys(alertPriority).flatMap((category, index) =>
    (personalCategory(category) ? ["speaker"] : ["speaker", "teammate"]).map(
      (recipient) => ({
        category,
        recipient,
        claim: `c${index}`,
        speechEndMs: 3000 + index * 300_000,
        critical: index === 0,
        ruleId: index === 0 ? "rule" : undefined,
      })
    )
  );
  const renders = expected.map((r) => ({
    ...r,
    session,
    id: `${session}-${r.claim}`,
    renderedMs: r.speechEndMs + 1400,
  }));
  const withdrawn = [
    { id: renders[0].id, recipient: "speaker" },
    { id: renders[1].id, recipient: "teammate" },
  ];
  return {
    session,
    authorizedViewers: ["speaker", "teammate"],
    startMs: 100,
    endMs: 3_600_100,
    samples: [
      {
        session,
        id: "mixed",
        expected,
        renders,
        expectedWithdrawals: withdrawn,
        withdrawals: withdrawn.map((v) => ({ ...v })),
        errors: [],
        charges: [],
        evaluations: 1800,
        accounted: 1800,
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
  report.languages = {
    en: {
      model: reference.model,
      stt: reference.stt,
      reference: reference.commit,
      profile: "provider-backed",
      embeddingMode: "provider",
      clock: "last-word-to-desktop",
      labelsSha256: "c".repeat(64),
      referenceLabelsSha256: "c".repeat(64),
      rooms: Array.from({ length: 100 }, (_, i) => syntheticRoom(i)),
    },
  };
  return report;
}
