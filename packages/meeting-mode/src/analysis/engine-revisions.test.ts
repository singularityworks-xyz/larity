import { describe, expect, mock, test } from "bun:test";
import { AlertPublisher } from "../alerts/publisher";
import type { Alert } from "../alerts/types";
import type { Utterance } from "../transcript/utterances/types";
import {
  analysis,
  deferred,
  fixture,
  until,
  utterance,
} from "./engine-live.fixture";
import type { LiveAnalysis } from "./live/live-analyzer";
import { LiveRevisions, replaces } from "./live/revisions";

describe("explicit corrections", () => {
  const prior = {
    ...utterance(0, "Apply a 25% discount to this order."),
    channel: 0,
  };
  const current = {
    ...utterance(1, "Sorry, I meant 15% off the order."),
    channel: 0,
  };
  test("requires a recent single claim and the same verified speaker", () => {
    expect(replaces(current, prior)).toBe(true);
    for (const change of [
      { channel: 1 },
      { sessionId: "other" },
      { timestamp: 99_999 },
      { speaker: { ...prior.speaker, userId: "bob" } },
      { speaker: { ...prior.speaker, confidence: 0 } },
      { text: "Sorry about the 25%." },
      { text: "The next order gets 5%." },
      { text: "Sorry, I meant 5 units." },
    ]) {
      expect(replaces({ ...current, ...change }, prior)).toBe(false);
    }
    expect(
      replaces(current, {
        ...prior,
        text: "Give 25% off and publish the draft.",
      })
    ).toBe(false);
  });
  test("withdraws only the old ID while surfacing a still risky replacement", async () => {
    const history: Utterance[] = [];
    const f = fixture(
      {
        analyze: async () => ({
          ...analysis(),
          correctedUtteranceId: history[0]?.utteranceId,
        }),
      },
      { history }
    );
    await f.engine.evaluateUtterance(prior);
    history.push(prior);
    await f.engine.evaluateUtterance(current);
    expect(f.alerts).toHaveLength(2);
    expect(f.removed).toEqual(f.alerts.slice(0, 1));
    expect(f.alerts[1]?.id).not.toBe(f.alerts[0]?.id);
  });
  test("an earlier decision finishing last cannot resurrect a corrected warning", async () => {
    const f = fixture({ analyze: async () => analysis() });
    await f.engine.evaluateUtterance(prior);
    const alert = f.alerts[0];
    if (!alert) {
      throw new Error("expected alert");
    }
    const revisions = new LiveRevisions();
    const pub = {
      publish: mock(async () => undefined),
      retract: mock(async () => undefined),
    };
    await revisions.retract(pub, prior);
    expect(await revisions.publish(pub, prior.sessionId, alert)).toBe(false);
    expect(pub.publish).not.toHaveBeenCalled();
    expect(
      await revisions.publish(pub, prior.sessionId, {
        ...alert,
        category: "information_risk",
      })
    ).toBe(true);
  });
  test("waits for partial delivery before one retraction", async () => {
    const f = fixture({ analyze: async () => analysis() });
    await f.engine.evaluateUtterance(prior);
    const alert = f.alerts[0];
    if (!alert) {
      throw new Error("expected alert");
    }
    const revisions = new LiveRevisions();
    const calls: string[] = [];
    const pub = {
      publish: () => {
        calls.push("publish");
        return Promise.reject(new Error("failed route"));
      },
      retract: (_id: string, a: Alert) => {
        calls.push(a.id);
        return Promise.resolve();
      },
    };
    const sent = revisions
      .publish(pub, prior.sessionId, alert)
      .catch(() => false);
    await Promise.all([
      sent,
      revisions.retract(pub, prior),
      revisions.retract(pub, prior),
    ]);
    expect(calls).toEqual(["publish", alert.id]);
  });
});

test("a personal retraction delivers only the ID on the original channel", async () => {
  const f = fixture({ analyze: async () => analysis() });
  await f.engine.evaluateUtterance(utterance(0));
  const alert = f.alerts[0];
  if (!alert) {
    throw new Error("expected alert");
  }
  const messages: { channel: string; message: string }[] = [];
  const publisher = new AlertPublisher({
    sessionId: "live-test",
    redis: {
      publish: (channel, message) => {
        messages.push({ channel, message });
        return Promise.resolve(1);
      },
    },
  });
  await publisher.publish(alert);
  await publisher.retract(alert);
  expect(messages).toHaveLength(2);
  expect(messages[1]?.channel).toBe(messages[0]?.channel);
  expect(messages[1]?.message).toBe(
    JSON.stringify({ type: "alert_retracted", id: alert.id })
  );
});

test("delivers every supported risk once with independent stable IDs", async () => {
  const date = analysis().response;
  if (!date) {
    throw new Error("expected test response");
  }
  const f = fixture({
    analyze: async () => ({
      ...analysis(),
      responses: [
        { ...date, claimIndex: 0, evidenceId: "utterance:1" },
        {
          ...date,
          claimIndex: 1,
          evidenceId: "current",
          alertType: "risky_commitment" as const,
        },
      ],
    }),
  });
  const turn = utterance(
    0,
    "We changed delivery to June. We promise a free migration."
  );
  const result = await f.engine.evaluateUtterance(turn);
  expect(f.alerts.map((a) => a.category)).toEqual([
    "self_contradiction",
    "risky_commitment",
  ]);
  expect(new Set(f.alerts.map((a) => a.id)).size).toBe(2);
  expect(result.tier4Outcome?.deliveries?.map((d) => d.surfaced)).toEqual([
    true,
    true,
  ]);
  expect(f.persisted).toHaveLength(1);
});

test("a failed delivery cannot hide a sibling or change its ID on replay", async () => {
  const date = analysis().response;
  if (!date) {
    throw new Error("missing response");
  }
  const run = async () => {
    const f = fixture(
      {
        analyze: async () => ({
          ...analysis(),
          responses: [
            { ...date, claimIndex: 0, evidenceId: "utterance:1" },
            {
              ...date,
              claimIndex: 1,
              evidenceId: "current",
              alertType: "risky_commitment",
            },
          ],
        }),
      },
      {
        onPublish: (alert) =>
          alert.claimIndex === 0
            ? Promise.reject(new Error("route down"))
            : Promise.resolve(),
      }
    );
    const result = await f.engine.evaluateUtterance(
      utterance(1, "We changed delivery to June. We promise a free migration.")
    );
    expect(result.tier4Outcome?.deliveries?.map((d) => d.surfaced)).toEqual([
      false,
      true,
    ]);
    expect(result.tier4Outcome?.surfaced).toBe(true);
    expect(result.tier4Response?.alertType).toBe("risky_commitment");
    f.engine.closeAll();
    return f.alerts.map((a) => a.id);
  };
  expect(await run()).toEqual(await run());
});

describe("meeting-wide claim revisions", () => {
  const prior = {
    ...utterance(
      0,
      "We guarantee Friday delivery for Atlas. Give the hotel an 18% discount."
    ),
    channel: 0,
  };
  const current = {
    ...utterance(1500, "Correction, I meant an 8% discount for the hotel."),
    channel: 0,
  };
  const fakes = () => {
    const base = analysis().response;
    if (!base) {
      throw new Error("need fixture alert");
    }
    const date = {
      ...base,
      claimIndex: 0,
      evidenceId: "current",
      alertType: "risky_commitment" as const,
    };
    const price = {
      ...base,
      claimIndex: 1,
      evidenceId: "constraint:discount",
      alertType: "policy_violation" as const,
      routing: "shared" as const,
      targetUserId: undefined,
    };
    return { date, price };
  };
  test("correcting the discount retains its sibling and removes stale history", async () => {
    const { date, price } = fakes();
    const history: Utterance[] = [];
    const f = fixture(
      {
        analyze: (context) => {
          if (context.triggerUtteranceId === prior.utteranceId) {
            return Promise.resolve({
              ...analysis(),
              response: date,
              responses: [date, price],
            });
          }
          const corrections = context.correctionCandidates ?? [];
          return Promise.resolve({
            ...analysis(),
            response: null,
            responses: [],
            corrections,
          });
        },
      },
      { history }
    );
    await f.engine.evaluateUtterance(prior);
    history.push(prior);
    await f.engine.evaluateUtterance(current);
    expect(f.removed.map((a) => a.id)).toEqual(
      f.alerts.slice(1, 2).map((a) => a.id)
    );
    await f.engine.evaluateUtterance({ ...utterance(1510), channel: 0 });
    expect(f.contexts.at(-1)?.recentUtterances.map((u) => u.text)).toEqual([
      "We guarantee Friday delivery for Atlas.",
    ]);
    expect(prior.text).toContain("18%");
    f.engine.closeAll();
  });
  test("a late correction cannot retract a disclosure, even with other warnings", async () => {
    const { date, price } = fakes();
    const f = fixture({
      analyze: async (context) =>
        context.triggerUtteranceId === prior.utteranceId
          ? {
              ...analysis(),
              response: date,
              responses: [
                date,
                price,
                { ...price, alertType: "information_risk" },
              ],
            }
          : {
              ...analysis(),
              response: null,
              responses: [],
              corrections: context.correctionCandidates,
            },
    });
    await f.engine.evaluateUtterance(prior);
    await f.engine.evaluateUtterance(current);
    expect(f.alerts).toHaveLength(3);
    expect(f.removed.map((a) => a.category)).toEqual(["policy_violation"]);
    f.engine.closeAll();
  });
  test("a correction completing before the original decision suppresses only the retired claim", async () => {
    const { date, price } = fakes();
    const pending = deferred<LiveAnalysis>();
    const f = fixture({
      analyze: (context) =>
        context.triggerUtteranceId === prior.utteranceId
          ? pending.promise
          : Promise.resolve({
              ...analysis(),
              response: null,
              responses: [],
              corrections: context.correctionCandidates,
            }),
    });
    const first = f.engine.evaluateUtterance(prior);
    await until(() => f.contexts.length === 1);
    const second = f.engine.evaluateUtterance(current);
    await until(() => f.contexts.length === 2);
    pending.resolve({
      ...analysis(),
      response: date,
      responses: [date, price],
    });
    await Promise.all([first, second]);
    expect(f.alerts.map((a) => a.category)).toEqual(["risky_commitment"]);
    expect(f.persisted[0]).toMatchObject({
      statement: "We guarantee Friday delivery for Atlas.",
      embedding: [],
      extractedData: { amount: undefined },
    });
    expect(f.removed).toEqual([]);
    f.engine.closeAll();
  });
  test("never removes a valid warning when the risky replacement could not be delivered", async () => {
    const { price } = fakes();
    const f = fixture(
      {
        analyze: async (context) => ({
          ...analysis(),
          response: price,
          responses: [price],
          corrections: context.correctionCandidates,
        }),
      },
      {
        onPublish: (alert) =>
          alert.triggerUtteranceId === current.utteranceId
            ? Promise.reject(new Error("route unavailable"))
            : Promise.resolve(),
      }
    );
    await f.engine.evaluateUtterance(prior);
    const result = await f.engine.evaluateUtterance({
      ...current,
      text: "Correction: give the hotel a 17% discount.",
    });
    expect(result.tier4Outcome?.deliveries?.[0]?.failed).toBe(true);
    expect(f.removed).toEqual([]);
    f.engine.closeAll();
  });
  test("uses corrected terms after they fall outside the recent history window", async () => {
    const { price } = fakes();
    const f = fixture({
      analyze: async (context) =>
        context.triggerUtteranceId === prior.utteranceId
          ? { ...analysis(), response: price, responses: [price] }
          : {
              ...analysis(),
              response: null,
              responses: [],
              corrections: context.correctionCandidates,
            },
    });
    await f.engine.evaluateUtterance(prior);
    await f.engine.evaluateUtterance(current);
    await f.engine.evaluateUtterance({
      ...utterance(3400, "What discount did we agree on for the hotel?"),
      channel: 0,
    });
    expect(f.contexts.at(-1)?.revisedClaims?.map((c) => c.text)).toEqual([
      current.text,
    ]);
    f.engine.closeAll();
  });
});

test("a correction during inference invalidates only the comparison citing the retired clause", async () => {
  const prior = {
    ...utterance(
      0,
      "Give Atlas an 18% discount. We guarantee Friday delivery for Orion."
    ),
    channel: 0,
  };
  const pending = {
    ...utterance(1, "Atlas gets no discount. Orion cannot ship before Monday."),
    channel: 0,
  };
  const edit = {
    ...utterance(2, "Correction, I meant an 8% discount for Atlas."),
    channel: 0,
  };
  const history: Utterance[] = [];
  const slow = deferred<LiveAnalysis>();
  const base = analysis().response;
  if (!base) {
    throw new Error("missing response");
  }
  const f = fixture(
    {
      grouped: true,
      analyze: (ctx) => {
        if (ctx.triggerUtteranceId === pending.utteranceId) {
          return slow.promise;
        }
        if (ctx.triggerUtteranceId === prior.utteranceId) {
          return Promise.resolve({
            ...analysis(),
            response: {
              ...base,
              claimIndex: 0,
              alertType: "policy_violation",
              routing: "shared",
              targetUserId: undefined,
            },
          });
        }
        return Promise.resolve({
          ...analysis(),
          response: null,
          responses: [],
          corrections: ctx.correctionCandidates,
        });
      },
    },
    { history }
  );
  await f.engine.evaluateUtterance(prior);
  history.push(prior);
  const earlier = f.engine.evaluateUtterance(pending);
  await until(() => f.contexts.length === 2);
  const correction = f.engine.evaluateUtterance(edit);
  await until(() => f.removed.length === 1);
  const responses = [0, 1].map((index) => ({
    ...base,
    claimIndex: index,
    evidenceId: `utterance:${prior.utteranceId}`,
    evidenceClause: index,
  }));
  slow.resolve({ ...analysis(), responses });
  const [result] = await Promise.all([earlier, correction]);
  expect(f.alerts.slice(1).map((a) => a.claimIndex)).toEqual([1]);
  expect(result.tier4Outcome?.incomplete).toBe(true);
  expect(result.tier4Response?.claimIndex).toBe(1);
  f.engine.closeAll();
});

for (const source of ["original", "correction"]) {
  for (const phase of ["decision", "delivery"]) {
    test(`a rewritten ${source} during ${phase} cannot withdraw an existing warning`, async () => {
      const original = {
        ...utterance(0, "Give Atlas an 18% discount."),
        channel: 0,
        revision: 1,
      };
      const correction = {
        ...utterance(1, "Correction, give Atlas an 8% discount."),
        channel: 0,
        revision: 1,
      };
      const history = [original, correction];
      const invalidate = () => {
        if (source === "original") {
          history[0] = { ...original, revision: 2 };
          return;
        }
        history[1] = {
          ...correction,
          text: "The Atlas discount remains unchanged.",
          revision: 2,
        };
      };
      const base = analysis().response;
      if (!base) {
        throw new Error("missing warning");
      }
      const f = fixture(
        {
          grouped: true,
          analyze: (ctx) => {
            const edit = ctx.triggerUtteranceId === correction.utteranceId;
            if (edit && phase === "decision") {
              invalidate();
            }
            return Promise.resolve({
              ...analysis(),
              response: null,
              responses:
                edit && phase === "decision"
                  ? []
                  : [{ ...base, claimIndex: 0 }],
              corrections: ctx.correctionCandidates,
            });
          },
        },
        {
          history,
          onPublish: (alert) => {
            if (alert.triggerUtteranceId === correction.utteranceId) {
              invalidate();
            }
            return Promise.resolve();
          },
        }
      );
      await f.engine.evaluateUtterance(original);
      const result = await f.engine.evaluateUtterance(correction);
      f.engine.closeAll();
      expect(f.contexts.at(-1)?.correctionCandidates).toHaveLength(1);
      expect(history[source === "original" ? 0 : 1]?.revision).toBe(2);
      expect(f.removed).toHaveLength(0);
      expect(result.tier4Outcome?.incomplete).toBe(true);
    });
  }
}
