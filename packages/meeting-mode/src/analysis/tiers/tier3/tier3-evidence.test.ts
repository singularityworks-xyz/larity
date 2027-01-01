import { describe, expect, mock, test } from "bun:test";
import type { PreloadedContextPayload } from "../../../constraint/types";
import type { Utterance } from "../../../transcript/utterances/types";
import { hydrateTier4HistoricalMatches } from "../tier4/tier4-context";
import { Tier3SearchEngine } from "./tier3";

const payload: PreloadedContextPayload = {
  version: 1,
  sessionId: "s",
  meetingId: "m",
  orgId: "org",
  clientId: "client",
  loadedAt: 0,
  openDecisions: [],
  knownConstraints: [],
  priorCommitments: [],
  activePolicyGuardrails: [],
  calendarAgendaItems: [],
  clientNameList: [],
  keywordBlocklists: [],
};

describe("organization evidence retrieval", () => {
  test("a single database query returns usable evidence outside the preload", async () => {
    const rows = [
      {
        type: "decision",
        id: "not-preloaded",
        item: "Approved budget: USD 4000",
        score: 0.91,
      },
    ];
    const query = mock(() => Promise.resolve(rows));
    const result = await new Tier3SearchEngine({ queryMemory: query }).evaluate(
      { embedding: [1, 0], sessionId: "s" } as Utterance,
      payload,
      { search: () => [] },
      []
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(result.forceTier4).toBe(true);
    expect(
      hydrateTier4HistoricalMatches(payload, result.memoryMatches)[0]?.item
    ).toBe("Approved budget: USD 4000");
  });
});

describe("empty memory fast path", () => {
  test("a bounded preload alone cannot establish that semantic evidence is absent", async () => {
    const probe = mock(() => Promise.resolve([{ available: true }]));
    const search = new Tier3SearchEngine({ probeMemory: probe });
    expect(await search.canSkipMemory(payload)).toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(
      await new Tier3SearchEngine({
        probeMemory: () => Promise.resolve([]),
      }).canSkipMemory(payload)
    ).toBe(false);
    expect(
      await new Tier3SearchEngine({
        probeMemory: () => Promise.reject(new Error("offline")),
      }).canSkipMemory(payload)
    ).toBe(false);
  });

  test("skip a vector only when historical rows are absent and every policy fits", async () => {
    const probe = mock(() => Promise.resolve([{ available: false }]));
    const search = new Tier3SearchEngine({ probeMemory: probe });
    expect(await search.canSkipMemory(null)).toBe(true);
    expect(await search.canSkipMemory(payload)).toBe(true);
    const policy = {
      id: "rule",
      name: "Limit",
      clientId: null,
      ruleType: "CUSTOM",
      description: "Limit discounts",
      pattern: null,
      keywords: [],
      severity: "BLOCK",
    };
    expect(
      await search.canSkipMemory({
        ...payload,
        activePolicyGuardrails: [policy],
      })
    ).toBe(true);
    expect(
      await search.canSkipMemory({
        ...payload,
        activePolicyGuardrails: Array.from({ length: 25 }, (_, i) => ({
          ...policy,
          id: String(i),
        })),
      })
    ).toBe(false);
    expect(
      await search.canSkipMemory({
        ...payload,
        priorCommitments: [{ id: "one", content: "March", createdAt: 2 }],
      })
    ).toBe(false);
    expect(probe).toHaveBeenCalledTimes(2);
  });
});

test("a held archive query returns unavailable without losing ledger results", async () => {
  const started = Promise.withResolvers();
  const query = Promise.withResolvers<[]>();
  const abort = new AbortController();
  const search = new Tier3SearchEngine({
    queryMemory: () => {
      started.resolve();
      return query.promise;
    },
  });
  const evaluation = search.evaluate(
    { embedding: [1, 0], sessionId: "s" } as Utterance,
    payload,
    { search: () => [{ id: "prior", score: 0.91 }] },
    [],
    abort.signal
  );
  await started.promise;
  abort.abort();
  expect(await evaluation).toMatchObject({
    memoryStatus: "unavailable",
    memoryMatches: [],
    ledgerMatches: [{ id: "prior", score: 0.91 }],
  });
  query.resolve([]);
});
