import { expect, test } from "bun:test";
import { SpeakerIdentifier } from "../transcript/speakers/identifier";
import { analysis, fixture, utterance } from "./engine-live.fixture";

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
