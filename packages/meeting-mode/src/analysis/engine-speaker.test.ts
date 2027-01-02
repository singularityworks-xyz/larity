import { expect, test } from "bun:test";
import { SpeakerIdentifier } from "../transcript/speakers/identifier";
import { withoutRevokedIdentity } from "../transcript/speakers/mappings";
import type { Utterance } from "../transcript/utterances/types";
import { analysis, fixture, utterance } from "./engine-live.fixture";
import { conflict, decide, placement } from "./live/comparison.fixture";

test("an external role alone still allows one spoken directory suggestion without assigning a name", async () => {
  const f = fixture({
    analyze: async () => ({ ...analysis(), response: null }),
  });
  const identifier = new SpeakerIdentifier("live-test");
  identifier.changeParticipantRole("spk_1002", "EXTERNAL");
  const speaker = identifier.identifySpeakerForFinal(1002, 1234);
  expect(speaker).toMatchObject({
    confidence: 1,
    type: "EXTERNAL",
    name: "Speaker 3",
  });
  await f.engine.evaluateUtterance({
    ...utterance(1, "Hi, I'm Grace."),
    channel: 1,
    speaker: { ...speaker, name: "Another Contact" },
  });
  expect(f.suggestions).toEqual([]);
  await f.engine.evaluateUtterance({
    ...utterance(2, "My name is Grace."),
    channel: 1,
    speaker,
  });
  expect(f.suggestions).toEqual([["live-test", "1002", "client-1", "Grace"]]);
  expect(identifier.getSpeakerMapping(1002)?.clientMemberId).toBeUndefined();
  f.engine.closeAll();
});

function speakerChange(original = utterance(1)) {
  const stale = {
    ...original,
    revision: 1,
    channel: 1,
    speaker: {
      ...original.speaker,
      isCurrentUser: false,
      diarizationIndices: [1002],
    },
  };
  const revised = {
    ...stale,
    revision: 2,
    speaker: {
      confidence: 1,
      speakerId: "spk_1002",
      type: "EXTERNAL" as const,
      name: "Speaker 3",
      diarizationIndices: [1002],
      isCurrentUser: false,
    },
  };
  return { stale, revised };
}

test("a revoked teammate cannot receive a pending personal alert or own its commitment", async () => {
  const { stale, revised } = speakerChange();
  const history = [stale];
  const f = fixture(
    {
      grouped: true,
      analyze: () => {
        history.splice(0, 1, revised);
        return Promise.resolve(analysis());
      },
    },
    { history }
  );
  await f.engine.evaluateUtterance(stale);
  expect(f.alerts).toEqual([]);
  expect(f.persisted).toHaveLength(1);
  expect(f.persisted[0]).toMatchObject({ speaker: revised.speaker });
  f.engine.closeAll();
});

for (const when of ["inference", "delivery"]) {
  test(`a voice detached during ${when} cannot retract a teammate's warning`, async () => {
    const { stale: prior } = speakerChange(
      utterance(1, "Give Atlas an 18% discount.")
    );
    const { stale: correction, revised } = speakerChange(
      utterance(2, "Correction: give Atlas an 8% discount.")
    );
    const history = [prior];
    const { response } = analysis();
    if (!response) {
      throw new Error("Missing fixture warning");
    }
    const risks = [{ ...response, claimIndex: 0 }];
    const f = fixture(
      {
        grouped: true,
        analyze: (context) => {
          const corrections = context.correctionCandidates;
          const detach = when === "inference" && corrections?.length;
          if (detach) {
            history.push(revised);
          }
          return Promise.resolve({
            ...analysis(),
            response: null,
            responses: detach ? [] : risks,
            corrections,
          });
        },
      },
      {
        history,
        onPublish: (alert) => {
          if (alert.triggerUtteranceId === correction.utteranceId) {
            history.push(revised);
          }
          return Promise.resolve();
        },
      }
    );
    await f.engine.evaluateUtterance(prior);
    await f.engine.evaluateUtterance(correction);
    expect(f.contexts.at(-1)?.correctionCandidates).toHaveLength(1);
    expect(f.alerts).toHaveLength(when === "inference" ? 1 : 2);
    expect(history.at(-1)).toBe(revised);
    expect(f.removed).toEqual([]);
    f.engine.closeAll();
  });
}

function correctionPair() {
  const { stale: original } = speakerChange(
    utterance(1, "We offer Atlas an 18% discount.")
  );
  const { stale: correction } = speakerChange(
    utterance(2, "Correction: offer Atlas 8% instead.")
  );
  correction.speaker.diarizationIndices = [1003];
  const voices = new SpeakerIdentifier("live-test");
  const speakerForAnalysis = ({ speaker }: Pick<Utterance, "speaker">) =>
    withoutRevokedIdentity(speaker, (index) => voices.getSpeakerMapping(index));
  return { original, correction, voices, speakerForAnalysis };
}

test("a later slot for the same account cannot correct a reassigned original voice", async () => {
  const { original, correction, voices, speakerForAnalysis } = correctionPair();
  const f = fixture(
    {
      grouped: true,
      analyze: (ctx) => {
        const result = analysis();
        if (
          ctx.triggerUtteranceId === original.utteranceId &&
          result.response
        ) {
          return Promise.resolve({
            ...result,
            responses: [{ ...result.response, claimIndex: 0 }],
          });
        }
        voices.changeParticipantRole("spk_1002", "EXTERNAL");
        return Promise.resolve({
          ...result,
          response: null,
          responses: [],
          corrections: ctx.correctionCandidates,
        });
      },
    },
    { speakerForAnalysis }
  );
  await f.engine.evaluateUtterance(original);
  await f.engine.evaluateUtterance(correction);
  expect(f.contexts.at(-1)?.correctionCandidates).toHaveLength(1);
  expect(f.alerts).toHaveLength(1);
  expect(f.removed).toEqual([]);
  f.engine.closeAll();
});

for (const revoked of [null, "spk_1002", "spk_1003"]) {
  test(`a restored withdrawal rechecks both voice slots before sending (revoked: ${revoked})`, async () => {
    const { original, correction, voices, speakerForAnalysis } =
      correctionPair();
    const receipt = {
      id: "old",
      category: "risky_commitment" as const,
      targetUserId: "ada",
      claimIndex: 0,
    };
    const claim = { claimIndex: 0, utteranceId: original.utteranceId };
    const f = fixture(
      {
        grouped: true,
        analyze: () => Promise.reject(new Error("unexpected model call")),
      },
      {
        speakerForAnalysis,
        analysisStore: {
          load: () =>
            Promise.resolve([
              {
                utterance: original,
                checkpoint: {
                  state: "complete",
                  version: 1,
                  attempt: 1,
                  outcome: { delivered: [receipt] },
                },
              },
              {
                utterance: correction,
                checkpoint: {
                  state: "deferred",
                  version: 1,
                  attempt: 1,
                  reason: "withdrawal",
                  outcome: {
                    withdrawalPending: true,
                    corrections: [claim],
                    withdrawalRoutes: [{ ...claim, ...receipt }],
                  },
                },
              },
            ]),
          save: (_, next) => {
            if (revoked && next.reason === "recovering") {
              voices.changeParticipantRole(revoked, "EXTERNAL");
            }
            return Promise.resolve(true);
          },
        },
      }
    );
    await f.engine.resumeAnalysis("live-test");
    await f.engine.waitForIdle("live-test");
    expect(f.contexts).toEqual([]);
    expect(f.removed.map((a) => a.id)).toEqual(revoked ? [] : ["old"]);
    f.engine.closeAll();
  });
}

test("an earlier teammate reassigned during inference no longer supports a conflict", async () => {
  const { stale, revised } = speakerChange(utterance(0));
  const history = [stale];
  const f = fixture(
    {
      grouped: true,
      analyze: () => {
        history.splice(0, 1, revised);
        const response = analysis().response;
        if (!response) {
          throw new Error("missing response");
        }
        return Promise.resolve({
          ...analysis(),
          response: {
            ...response,
            evidenceId: `utterance:${stale.utteranceId}`,
            evidenceClause: 0,
            claimIndex: 0,
          },
        });
      },
    },
    { history }
  );
  const result = await f.engine.evaluateUtterance(utterance(1));
  expect(f.alerts).toHaveLength(0);
  expect(result.tier4Outcome?.incomplete).toBe(true);
  f.engine.closeAll();
});

test("unchanged formatted words cannot carry proof across a new transcript revision", async () => {
  for (const changed of [0, 1]) {
    const history = [
      { ...utterance(0), revision: 1 },
      { ...utterance(1), revision: 1 },
    ];
    const [prior, turn] = history;
    if (!(prior && turn)) {
      throw new Error("missing turns");
    }
    const f = fixture(
      {
        grouped: true,
        analyze: () => {
          const source = history[changed];
          if (!source) {
            throw new Error("missing turn");
          }
          history[changed] = { ...source, revision: 2 };
          const response = analysis().response;
          if (!response) {
            throw new Error("missing response");
          }
          return Promise.resolve({
            ...analysis(),
            response: {
              ...response,
              evidenceId: `utterance:${prior.utteranceId}`,
              evidenceClause: 0,
              claimIndex: 0,
            },
          });
        },
      },
      { history }
    );
    const result = await f.engine.evaluateUtterance(turn);
    expect(f.alerts).toHaveLength(0);
    expect(result.tier4Outcome?.incomplete).toBe(true);
    f.engine.closeAll();
  }
});

test("a paired promise loses publication authority when its trigger changes in flight", async () => {
  for (const change of ["revision", "echo", "evicted", "voice"]) {
    const turn = {
      ...utterance(1, "We guarantee first place in search."),
      revision: 1,
      channel: 0,
    };
    const history = [turn];
    const f = fixture(
      {
        grouped: true,
        analyze: async (ctx) => {
          const { result } = await decide(
            [
              {
                ...conflict,
                kind: "risky_commitment",
                comparison: null,
                assurance: placement,
                ref: 0,
              },
            ],
            ctx
          );
          expect(result.response?.alertType).toBe("risky_commitment");
          const update = {
            revision: 2,
            text: "We cannot guarantee first place in search.",
          };
          if (change === "voice") {
            turn.speaker.diarizationIndices[0] = 1999;
          } else if (change === "revision") {
            history[0] = { ...turn, ...update };
          } else {
            if (change === "evicted") {
              history.pop();
            }
            Object.assign(turn, update);
          }
          return result;
        },
      },
      { history }
    );
    const result = await f.engine.evaluateUtterance(turn);
    f.engine.closeAll();
    expect(f.alerts).toHaveLength(0);
    expect(result.tier4Outcome?.incomplete).toBe(true);
  }
});

test("a surviving citation cannot silently lose the condition governing it", async () => {
  const original = utterance(
    0,
    "If you sign today, we promise Friday delivery. Atlas ships in June."
  );
  const history = [original];
  const f = fixture(
    {
      grouped: true,
      analyze: () => {
        history[0] = {
          ...original,
          text: "we promise Friday delivery. Atlas ships in June.",
        };
        const base = analysis().response;
        if (!base) {
          throw new Error("Missing fixture response");
        }
        return Promise.resolve({
          ...analysis(),
          responses: [1, 2].map((index) => ({
            ...base,
            claimIndex: index - 1,
            evidenceId: `utterance:${original.utteranceId}`,
            evidenceClause: index,
          })),
        });
      },
    },
    { history }
  );
  const result = await f.engine.evaluateUtterance(
    utterance(1, "We cannot deliver Friday. Atlas ships in July.")
  );
  f.engine.closeAll();
  expect(f.alerts.map((a) => a.claimIndex)).toEqual([1]);
  expect(result.tier4Outcome?.incomplete).toBe(true);
});

test("a paired disclosure requires the original transcript at publication even without a named speaker", async () => {
  for (const change of [
    "stable",
    "revision",
    "text",
    "channel",
    "assignment",
    "voice",
  ]) {
    const turn = {
      ...utterance(1, "The secret is blue."),
      channel: 1,
      revision: 1,
      speaker: {
        speakerId: "spk_1002",
        name: "Speaker 3",
        type: "EXTERNAL" as const,
        isCurrentUser: false,
        diarizationIndices: [1002],
        confidence: 0,
      },
    };
    const history: Utterance[] = [turn];
    const f = fixture(
      {
        grouped: true,
        analyze: async (ctx) => {
          const { result } = await decide(
            [
              {
                ...conflict,
                kind: "information_risk",
                comparison: null,
                ref: 0,
              },
            ],
            ctx
          );
          expect(result.response?.alertType).toBe("information_risk");
          if (change === "revision") {
            history[0] = { ...turn, revision: 2 };
          }
          if (change === "text") {
            turn.text = "The public label is blue.";
          }
          if (change === "channel") {
            turn.channel = 0;
          }
          if (change === "assignment") {
            turn.speaker.confidence = 1;
          }
          if (change === "voice") {
            turn.speaker.diarizationIndices[0] = 1003;
          }
          return result;
        },
      },
      { history }
    );
    const outcome = await f.engine.evaluateUtterance(turn);
    f.engine.closeAll();
    expect(f.alerts.length, change).toBe(change === "stable" ? 1 : 0);
    expect(!!outcome.tier4Outcome?.incomplete, change).toBe(
      change !== "stable"
    );
  }
});
