import { expect, test } from "bun:test";
import type { Utterance } from "../transcript/utterances/types";
import {
  emptyDecision,
  fixture,
  groupedRisk,
  recoveryFixtureStore,
  utterance,
} from "./engine-live.fixture";
import type { StoredAnalysis } from "./live/checkpoints";

async function retryReplacement(
  failure: "once" | "always" | "omitted" | "delayed"
) {
  const { store, records } = recoveryFixtureStore();
  const original = {
    ...utterance(1, "We offer Atlas an 18% discount."),
    channel: 0,
  };
  const replacement = {
    ...utterance(2, "Correction, offer Atlas a 17% discount."),
    channel: 0,
  };
  const delivered: string[] = [];
  let attempts = 0;
  let checkpoint: StoredAnalysis | undefined;
  const f = fixture(
    {
      grouped: true,
      analyze: async (context) => ({
        ...emptyDecision(),
        incomplete:
          failure === "delayed" &&
          context.utterance === replacement.text &&
          !records.has(replacement.utteranceId),
        responses:
          failure === "omitted" && attempts
            ? []
            : [groupedRisk(0, false, false)],
        corrections: context.correctionCandidates,
      }),
    },
    {
      analysisStore: {
        ...store,
        save: (turn, record) => {
          if (
            turn.utteranceId === replacement.utteranceId &&
            record.attempt === 2
          ) {
            checkpoint = { utterance: turn, checkpoint: record };
          }
          return store.save(turn, record);
        },
      },
      onPublish: (alert) => {
        if (
          alert.triggerUtteranceId === replacement.utteranceId &&
          (++attempts === 1 || failure !== "once")
        ) {
          return Promise.reject(new Error("delivery unavailable"));
        }
        delivered.push(alert.id);
        return Promise.resolve();
      },
    }
  );
  f.engine.evaluateUtteranceQueued(original);
  await f.engine.waitForIdle("live-test");
  f.engine.evaluateUtteranceQueued(replacement);
  await f.engine.waitForIdle("live-test");
  f.engine.closeAll();
  return {
    removed: f.removed.map((a) => a.id),
    delivered,
    records,
    store,
    checkpoint,
    result: records.get(replacement.utteranceId)?.checkpoint,
  };
}

test("a failed or subsequently omitted replacement cannot withdraw the old warning in recovery", async () => {
  for (const failure of ["always", "omitted"] as const) {
    const { removed, delivered, result } = await retryReplacement(failure);
    expect(delivered).toHaveLength(1);
    expect(removed).toEqual([]);
    expect(result?.state).toBe("unresolved");
  }
});

test("a high-severity replacement must be delivered before the original is withdrawn", async () => {
  const { removed, delivered, result } = await retryReplacement("once");
  expect(delivered).toHaveLength(2);
  expect(removed).toEqual(delivered.slice(0, 1));
  expect(result?.state).toBe("recovered");
  expect(result?.outcome?.delivered?.map((r) => r.id)).toEqual(
    delivered.slice(1)
  );
  expect(result?.outcome?.findings).toBeUndefined();
});

test("a failed recovery delivery is remembered after restart even if the next decision omits the risk", async () => {
  const { store, records, checkpoint } = await retryReplacement("delayed");
  if (!checkpoint) {
    throw new Error("Missing checkpoint after failed delivery");
  }
  expect(checkpoint.checkpoint.outcome?.undelivered).toHaveLength(1);
  const id = checkpoint.utterance.utteranceId;
  records.set(id, checkpoint);
  const f = fixture(
    {
      grouped: true,
      analyze: async (context) => ({
        ...emptyDecision(),
        corrections: context.correctionCandidates,
      }),
    },
    { analysisStore: store }
  );
  await f.engine.resumeAnalysis("live-test");
  await f.engine.waitForIdle("live-test");
  expect(f.removed).toEqual([]);
  expect(records.get(id)?.checkpoint.state).toBe("unresolved");
  f.engine.closeAll();
});

test("queued recovery cannot route a new personal warning to a revoked teammate", async () => {
  const { store, records } = recoveryFixtureStore();
  const original = utterance(2, "We will include migration at no charge.");
  const prior = {
    ...original,
    channel: 1,
    revision: 1,
    speaker: {
      ...original.speaker,
      isCurrentUser: false,
      diarizationIndices: [1002],
    },
  };
  const history: Utterance[] = [prior];
  let attempts = 0;
  const f = fixture(
    {
      grouped: true,
      analyze: () => {
        if (++attempts === 1) {
          return Promise.resolve({ ...emptyDecision(), incomplete: true });
        }
        history[0] = {
          ...prior,
          revision: 2,
          speaker: {
            ...prior.speaker,
            type: "EXTERNAL",
            name: "Speaker 3",
            userId: undefined,
            speakerId: "spk_1002",
          },
        };
        return Promise.resolve({
          ...emptyDecision(),
          responses: [groupedRisk(0, true)],
        });
      },
    },
    { analysisStore: store, history }
  );
  f.engine.evaluateUtteranceQueued(prior);
  await f.engine.waitForIdle(prior.sessionId);
  expect(attempts).toBeGreaterThanOrEqual(2);
  expect(f.alerts).toHaveLength(0);
  expect(
    records.get(prior.utteranceId)?.checkpoint.outcome?.findings ?? []
  ).toHaveLength(0);
  f.engine.closeAll();
});

function ruleRisk(id: string, personal: boolean) {
  return {
    ...groupedRisk(0, personal),
    guardrail: {
      id,
      name: id,
      clientId: null,
      ruleType: "CUSTOM",
      scope: "organization" as const,
      severity: "BLOCK" as const,
    },
    evidenceId: `constraint:preloaded-guardrail-${id}`,
  };
}

for (const mode of ["widen", "omit on retry", "keep private"] as const) {
  test(`a new-turn rule replacement preserves its audience and independent siblings (${mode})`, async () => {
    const { store, records } = recoveryFixtureStore();
    const original = {
      ...utterance(1, "We will deliver the deployment on Friday."),
      channel: 0,
    };
    const edit = {
      ...utterance(8, "Correction, we will deliver the deployment on Monday."),
      channel: 0,
    };
    let edits = 0;
    const f = fixture(
      {
        grouped: true,
        analyze: (context) => {
          if (context.utterance === original.text) {
            return Promise.resolve({
              ...emptyDecision(),
              responses: [ruleRisk("dates", true)],
            });
          }
          const omitted = ++edits > 1 && mode === "omit on retry";
          return Promise.resolve({
            ...emptyDecision(),
            incomplete: mode === "omit on retry" && !omitted,
            corrections:
              mode === "omit on retry" && !omitted
                ? undefined
                : context.correctionCandidates,
            responses: omitted
              ? []
              : [
                  {
                    ...ruleRisk("dates", mode === "keep private"),
                    claimIndex: 1,
                  },
                  { ...ruleRisk("approval", false), claimIndex: 1 },
                ],
          });
        },
      },
      { analysisStore: store }
    );
    for (const turn of [original, edit]) {
      f.engine.evaluateUtteranceQueued(turn);
      await f.engine.waitForIdle(turn.sessionId);
    }
    f.engine.closeAll();
    const routes = f.alerts.map((a) => [a.guardrail?.id, a.routing]);
    const checkpoint = records.get(edit.utteranceId)?.checkpoint;
    if (mode === "keep private") {
      expect(routes).toEqual([
        ["dates", "personal"],
        ["dates", "personal"],
        ["approval", "shared"],
      ]);
      const first = f.alerts[0];
      if (!first) {
        throw new Error("Expected a private warning");
      }
      expect(f.removed.map((alert) => alert.id)).toEqual([first.id]);
      expect(checkpoint?.state).toBe("complete");
    } else {
      expect(routes).toEqual([
        ["dates", "personal"],
        ["approval", "shared"],
      ]);
      expect(f.removed).toEqual([]);
      expect(checkpoint?.outcome?.corrections).toBeUndefined();
      expect(checkpoint).toMatchObject({
        state: "unresolved",
        reason: "replacement_audience",
        outcome: { delivered: [{ id: f.alerts[1]?.id }] },
      });
      expect(edits).toBe(1);
    }
  });
}

async function reviewRule(failure: boolean, changed: boolean) {
  const { store, records } = recoveryFixtureStore();
  const turn = utterance(101, "We will deliver the deployment this Friday.");
  let calls = 0;
  const f = fixture(
    {
      grouped: true,
      analyze: () => {
        const live = calls++ === 0;
        return Promise.resolve({
          ...emptyDecision(),
          incomplete: live,
          responses:
            live && !failure
              ? [ruleRisk("dates", true)]
              : [
                  ruleRisk("dates", live || !changed),
                  ruleRisk("approval", false),
                ],
        });
      },
    },
    {
      analysisStore: store,
      onPublish: (alert) =>
        failure && !alert.recovered
          ? Promise.reject(new Error("Missed initial receipt"))
          : Promise.resolve(),
    }
  );
  f.engine.evaluateUtteranceQueued(turn);
  await f.engine.waitForIdle("live-test");
  f.engine.closeAll();
  return {
    checkpoint: records.get(turn.utteranceId)?.checkpoint,
    routes: f.alerts
      .filter((a) => !failure || a.recovered)
      .map((a) => [a.guardrail?.id, a.routing]),
  };
}

test("review cannot reclassify a delivered private guardrail as a new shared warning", async () => {
  const { checkpoint, routes } = await reviewRule(false, true);
  expect(checkpoint?.state).toBe("recovered");
  expect(routes).toEqual([
    ["dates", "personal"],
    ["approval", "shared"],
  ]);
});

test("a failed shared sibling on one claim cannot authorize widening the failed private rule", async () => {
  const blocked = await reviewRule(true, true);
  expect(blocked.routes).toEqual([["approval", "shared"]]);
  expect(blocked.checkpoint?.state).toBe("unresolved");
  expect(blocked.checkpoint?.outcome?.undelivered).toMatchObject([
    { targetUserId: "ada" },
  ]);
  const valid = await reviewRule(true, false);
  expect(valid.checkpoint?.state).toBe("recovered");
  expect(valid.routes).toEqual([
    ["dates", "personal"],
    ["approval", "shared"],
  ]);
});

test("a failed background delivery does not starve another claim or repeat its receipt", async () => {
  const { store, records } = recoveryFixtureStore();
  const turn = {
    ...utterance(
      212,
      "I guarantee a Friday delivery. I will also give a 30% discount."
    ),
    channel: 0,
  };
  let calls = 0;
  const f = fixture(
    {
      grouped: true,
      analyze: () => {
        const live = calls++ === 0;
        return Promise.resolve({
          ...emptyDecision(),
          incomplete: live,
          responses: live ? [] : [groupedRisk(0, true), groupedRisk(1)],
        });
      },
    },
    {
      analysisStore: store,
      onPublish: (alert) =>
        alert.claimIndex === 0
          ? Promise.reject(new Error("Speaker unavailable"))
          : Promise.resolve(),
    }
  );
  try {
    f.engine.evaluateUtteranceQueued(turn);
    await f.engine.waitForIdle(turn.sessionId);
    const sent = f.alerts.filter((alert) => alert.claimIndex === 1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ recovered: true, routing: "shared" });
    const checkpoint = records.get(turn.utteranceId)?.checkpoint;
    expect(checkpoint?.state).toBe("unresolved");
    expect(checkpoint?.outcome?.undelivered).toMatchObject([
      { claimIndex: 0, targetUserId: "ada" },
    ]);
    expect(checkpoint?.outcome?.delivered).toMatchObject([
      { claimIndex: 1, id: sent[0]?.id },
    ]);
  } finally {
    f.engine.closeAll();
  }
});
