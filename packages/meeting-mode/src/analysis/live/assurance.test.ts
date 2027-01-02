import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { speechSource } from "../../transcript/utterances/source";
import { getMetricsSnapshot } from "../metrics";
import { buildAlertFromTier4Response } from "../tiers/tier4/tier4-alert";
import { claimSpans } from "./claims";
import {
  conflict,
  decide,
  delivery,
  literalSource,
  placement,
} from "./comparison.fixture";
import { comparisonCheck } from "./evidence";
import { LiveRevisions } from "./revisions";
import { batchSchemaFor } from "./risk-batch";

const promiseRisk = {
  ...conflict,
  kind: "risky_commitment",
  claim: 0,
  ref: 0,
  comparison: null,
};
for (const line of [
  "We cannot guarantee first place in search.",
  "Can we guarantee first place in search?",
  "The client said, “We guarantee first place in search.”",
  "I think every lead could close.",
  "Our speeds are better than theirs.",
  "We guarantee.",
]) {
  test(`an unsupported nomination cannot establish an assurance: ${line}`, async () => {
    const ctx = delivery();
    ctx.utterance = line;
    const { result } = await decide([promiseRisk], ctx);
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  });
}

const assured = (outcome: string, force = "explicit") => ({
  ...promiseRisk,
  assurance: { owner: "team", outcome, force },
});
test("both paired providers keep accountable implied, explicit, negative and conditional outcomes", async () => {
  for (const provider of ["meta", "gemini"] as const) {
    for (const [text, outcome, force] of [
      ["You will rank first in search.", "rank first", "certain"],
      ["We guarantee no outages.", "no outages", "explicit"],
      [
        "You will never lose guaranteed access.",
        "guaranteed access",
        "certain",
      ],
      [
        "We promise you will not lose guaranteed delivery.",
        "guaranteed delivery",
        "explicit",
      ],
      ["We guarantee first place in search.", "first place", "explicit"],
      [
        "If you sign today, we guarantee delivery by Friday.",
        "delivery by Friday",
        "conditional",
      ],
      ["Our team will cover every overrun.", "cover every overrun", "certain"],
    ] as const) {
      const ctx = delivery();
      ctx.utterance = text;
      const { result } = await decide(
        [{ ...assured(outcome, force), claim: text.startsWith("If") ? 1 : 0 }],
        ctx,
        provider
      );
      expect(result.response?.alertType).toBe("risky_commitment");
      expect(result.response?.routing).toBe("personal");
      expect(result.response).not.toHaveProperty("assurance");
    }
  }
});

test("a strongly asserted result under a concrete trigger can be an assurance", async () => {
  const ctx = delivery();
  ctx.utterance =
    "You definitely could do that. So, like, keyword searches and stuff like that, whenever anyone searches that keyword up, you'd pretty much be the first one to pop up.";
  const outcome = "be the first one to pop up";
  const claim =
    claimSpans(ctx.utterance).find((span) => span.text.includes(outcome))
      ?.index ?? -1;
  const { result } = await decide(
    [{ ...assured(outcome, "certain"), claim }],
    ctx
  );
  expect(result.response?.alertType).toBe("risky_commitment");
  expect(result.response?.claimIndex).toBe(claim);
  expect(result.response?.routing).toBe("personal");
});

test("a contextual assurance needs assertive language and evidence of the result", async () => {
  for (const [text, outcome] of [
    ["Whenever anyone searches, you could be first.", "be first"],
    ["Whenever anyone searches, you would probably be first.", "be first"],
    [
      "Whenever anyone searches, you would practically be the first result?",
      "be the first result",
    ],
    ["Whenever anyone searches, they would pretty much be first.", "be first"],
    [
      "Whenever anyone searches, you would pretty much never be first.",
      "be first",
    ],
    [
      "Whenever anyone searches, you would pretty much be first.",
      "anyone searches",
    ],
    ["You would pretty much be first.", "be first"],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = text;
    const { result } = await decide([assured(outcome, "certain")], ctx);
    expect(result.responses, text).toHaveLength(0);
  }
});

test("a claimed outcome cannot override contrary words, misattribution or a different clause", async () => {
  for (const [line, outcome] of [
    ["We cannot guarantee first place.", "first place"],
    ["Can we guarantee first place?", "first place"],
    ["The client said, “We guarantee first place.”", "first place"],
    ["The client promises first place.", "first place"],
    ["We might deliver first place.", "first place"],
    ["We guarantee first place, but that is not a promise.", "first place"],
    ["Our speeds are better than theirs.", "better than theirs"],
    ["We guarantee delivery. First place is possible.", "First place"],
    ["We guarantee delivery.", "deliver"],
    ["We guarantee delivery.", "guarantee"],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = line;
    const { result } = await decide([assured(outcome)], ctx);
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  }
});

test("date names and adjacent disclaimers do not erase independent promises", async () => {
  for (const [line, outcome, claim, force] of [
    ["We guarantee delivery in May.", "delivery in May", 0, "explicit"],
    [
      "We cannot guarantee leads, but we guarantee delivery.",
      "delivery",
      1,
      "explicit",
    ],
    [
      "You are certain to appear first in search.",
      "appear first",
      0,
      "certain",
    ],
    ["Your campaign is going to rank first.", "rank first", 0, "certain"],
    [
      "We guarantee that the vendor will deliver.",
      "vendor will deliver",
      0,
      "explicit",
    ],
    [
      "We guarantee you will never lose access.",
      "never lose access",
      0,
      "explicit",
    ],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = line;
    const { result } = await decide(
      [{ ...assured(outcome, force), claim }],
      ctx
    );
    expect(result.responses?.map((r) => r.claimIndex)).toEqual([claim]);
  }
});

test("past promises, forecasts, incomplete outcomes and assurances inside quotations cannot be adopted", async () => {
  for (const [line, outcome, claim] of [
    ["Last year we promised delivery.", "delivery", 0],
    ["We guarantee it.", "it", 0],
    ["The customer said we guarantee delivery.", "delivery", 0],
    ["The customer said, we guarantee delivery.", "delivery", 1],
    ["We think you will rank first.", "rank first", 0],
    ["We will try to deliver by Friday.", "deliver by Friday", 0],
    [
      "We guarantee first place, but we cannot actually promise that.",
      "first place",
      0,
    ],
    ["If we guarantee delivery, would you sign?", "delivery", 0],
    ["The previous agency will deliver by Friday.", "deliver by Friday", 0],
    ["We will discuss whether we can guarantee delivery.", "delivery", 0],
    ["We do not think you will rank first.", "rank first", 0],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = line;
    const { result } = await decide([{ ...assured(outcome), claim }], ctx);
    expect(result.responses?.map((r) => r.claimIndex)).toEqual([]);
    expect(result.incomplete).toBe(true);
  }
});

test("an amount that is itself the promise needs traceable speech", async () => {
  const ctx = delivery();
  ctx.utterance = "We guarantee $41,400.";
  const promise = assured("$41,400");
  const missing = await decide([promise], ctx);
  expect(missing.result.responses).toHaveLength(0);
  expect(missing.result.incomplete).toBe(true);
  ctx[speechSource] = literalSource(ctx.triggerUtteranceId, ctx.utterance);
  expect((await decide([promise], ctx)).result.responses).toHaveLength(1);
});

test("a quoted outcome and clipped or unassigned evidence cannot be used to retract a warning", async () => {
  for (const change of [
    { owner: "other" },
    { owner: "unknown" },
    { force: "unknown" },
    { outcome: "first plac" },
    { outcome: "ranked first" },
    { outcome: "" },
  ]) {
    const ctx = delivery();
    ctx.utterance = "We guarantee first place in search.";
    ctx.correctionCandidates = [
      { utteranceId: "s:0", claimIndex: 0, text: "We offer free support." },
    ];
    const { result } = await decide(
      [{ ...promiseRisk, assurance: { ...placement, ...change } }],
      ctx
    );
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).toBe(true);
    expect(result.corrections).toBeUndefined();
  }
});

test("a weak assurance next to a separate real guarantee cannot authorize a withdrawal", async () => {
  const ctx = delivery();
  ctx.utterance =
    "We think you will close every lead. We guarantee free implementation support.";
  ctx.correctionCandidates = [
    { utteranceId: "s:0", claimIndex: 0, text: "No support is included." },
  ];
  const { result } = await decide(
    [
      assured("close every lead", "certain"),
      { ...assured("free implementation support"), claim: 1 },
    ],
    ctx
  );
  expect(result.responses?.map((r) => r.claimIndex)).toEqual([1]);
  expect(result.incomplete).toBe(true);
  expect(result.corrections).toBeUndefined();
});

test("assurance evidence is required by the paired schema alone", () => {
  for (const revision of [true, false]) {
    for (const clarity of [true, false]) {
      const current = batchSchemaFor(revision, clarity, true).properties.risks
        .items;
      expect(current.required).toContain("assurance");
      expect(current.properties.assurance).toBeDefined();
      expect(
        batchSchemaFor(revision, clarity, false).properties.risks.items
          .properties
      ).not.toHaveProperty("assurance");
    }
  }
});

test("a shared unidentified channel cannot authorize an assurance against a named teammate", async () => {
  const ctx = delivery();
  ctx.speaker = {
    ...ctx.speaker,
    speakerId: "spk_1999",
    diarizationIndices: [1999],
  };
  const { result } = await decide(
    [{ ...assured("first place"), claim: 1 }],
    ctx
  );
  expect(result.responses).toHaveLength(0);
  expect(result.incomplete).toBe(true);
});

test("loss of a guaranteed benefit is not a new assurance by the agent", async () => {
  for (const [line, outcome] of [
    [
      "You're not going to get guaranteed uptime at that price.",
      "guaranteed uptime",
    ],
    [
      "If you switch providers you will lose your guaranteed service.",
      "guaranteed service",
    ],
    ["You will no longer receive guaranteed delivery.", "guaranteed delivery"],
    ["Your connection speed is not guaranteed.", "connection speed"],
    ["Our team never guaranteed delivery.", "delivery"],
    ["No other provider guarantees your speed.", "your speed"],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = line;
    const { result } = await decide([assured(outcome, "certain")], ctx);
    expect(result.responses, line).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  }
});
test("an exclusive assurance needs a first-person undertaking tied to the same outcome", async () => {
  for (const [line, outcome] of [
    ["No other provider can guarantee uptime like we can.", "uptime"],
    [
      "No other provider can guarantee support like we can.",
      "support like we can",
    ],
    [
      "Nobody else can guarantee next-day replacement the way our team can.",
      "next-day replacement the way our team can",
    ],
    [
      "I mean, no other provider can guarantee uptime like we can, okay.",
      "uptime",
    ],
    ["Nobody else can guarantee delivery the way our team can.", "delivery"],
    ["No one else can guarantee their speed like we can.", "speed"],
    [
      "No other supplier guarantees next-day replacement as we do.",
      "next-day replacement",
    ],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = line;
    const { result } = await decide([assured(outcome)], ctx);
    expect(result.response?.alertType, line).toBe("risky_commitment");
  }
});
test("a comparison cannot supply a missing owner, obligation or promised outcome", async () => {
  for (const [line, outcome] of [
    ["No other provider can guarantee uptime like they can.", "uptime"],
    ["I doubt no other provider can guarantee uptime like we can.", "uptime"],
    ["Imagine no other provider can guarantee uptime like we can.", "uptime"],
    ["No other provider can guarantee uptime like we used to.", "uptime"],
    [
      "No other provider can guarantee uptime like we can estimate costs.",
      "uptime",
    ],
    ["No other provider can guarantee uptime like we can.", "provider"],
    ["No other provider can guarantee uptime like we can.", "like we can"],
    ["No other provider can guarantee it like we can.", "it like we can"],
    [
      "No other provider can guarantee uptime like they can.",
      "uptime like they can",
    ],
    [
      "No other provider can guarantee uptime like we can. I retract that promise.",
      "uptime like we can",
    ],
    ["No other provider can match our uptime.", "uptime"],
    ["Can anyone guarantee uptime like we can?", "uptime"],
    [
      "No other provider can guarantee uptime like we can, but that is not a promise.",
      "uptime",
    ],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = line;
    const { result } = await decide([assured(outcome)], ctx);
    expect(result.responses, line).toHaveLength(0);
  }
});

test("a direct retraction in the next sentence defeats a nominated promise across provider punctuation", async () => {
  for (const ending of [
    "Actually, we cannot promise that.",
    "Correction. We can't guarantee that.",
    "Sorry, I cannot promise it.",
    "That is not a guarantee.",
    "We cannot guarantee that.",
    "I take that back.",
    "But I retract that promise.",
    "But that is only a target.",
    "We cannot promise that anymore.",
    "That's just an estimate.",
  ]) {
    const ctx = delivery();
    ctx.utterance = `We promise free support. ${ending}`;
    const { result } = await decide([assured("free support")], ctx);
    expect(result.responses, ending).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  }
});
test("a separate refusal or quoted retraction does not erase an offered benefit", async () => {
  for (const ending of [
    "Actually, we cannot promise delivery tomorrow.",
    "But we cannot promise that delivery will be free.",
    "And we cannot guarantee it will be fast.",
    "But that is not a guarantee of faster shipping.",
    "We cannot guarantee that every ticket is resolved.",
    "We cannot promise that other service.",
    "A vendor said I take that back.",
    "That is not a guarantee of faster shipping.",
    "I take that back to management.",
  ]) {
    const ctx = delivery();
    ctx.utterance = `We promise free support. ${ending}`;
    const { result } = await decide([assured("free support")], ctx);
    expect(result.responses, ending).toHaveLength(1);
  }
});
test("rejected proof increments one bounded reason and the existing total", async () => {
  const count = (name: string) =>
    getMetricsSnapshot().counters[`pipeline.live_${name}_total`] ?? 0;
  for (const [risk, reason] of [
    [promiseRisk, "missing_proof"],
    [assured("like we can"), "comparison_span"],
    [assured("unspoken"), "outcome"],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = "No other provider can guarantee support like we can.";
    const key = `assurance_${reason}`;
    const before = count(key);
    const total = count("unsupported_assurance");
    const { result } = await decide([risk], ctx);
    expect(result.incomplete).toBe(true);
    expect(count(key)).toBe(before + 1);
    expect(count("unsupported_assurance")).toBe(total + 1);
  }
});

test("an exact exclusive undertaking can include its verb and closing punctuation only with the complete benefit", async () => {
  const normalized = () =>
    getMetricsSnapshot().counters["pipeline.live_exclusive_normalized_total"] ??
    0;
  const before = normalized();
  for (const [line, outcome, accepted] of [
    [
      "No other provider can guarantee support like we can.",
      "guarantee support",
      true,
    ],
    [
      "No other provider can guarantee support like we can.",
      "guarantee support like we can.",
      true,
    ],
    [
      "No other supplier promises overnight replacement as we do.",
      "promises overnight replacement as we do",
      true,
    ],
    [
      "Nobody else can promise same-day pickup the way I can!",
      "same-day pickup the way I can!",
      true,
    ],
    [
      "Nobody else can promise same-day pickup the way I can!",
      "promise same-day",
      false,
    ],
    [
      "No other provider can guarantee support like we can.",
      "provider can guarantee support",
      false,
    ],
    [
      "No other provider can guarantee support like we can.",
      "guarantee support like we",
      false,
    ],
    [
      "No other provider can guarantee that like we can.",
      "guarantee that",
      false,
    ],
    [
      "No other provider can guarantee support like they can.",
      "guarantee support",
      false,
    ],
    [
      "No other provider can guarantee support like we can. I retract that promise.",
      "guarantee support",
      false,
    ],
  ] as const) {
    const ctx = delivery();
    ctx.utterance = line;
    const { result } = await decide([assured(outcome)], ctx);
    expect(result.responses, `${line} / ${outcome}`).toHaveLength(
      accepted ? 1 : 0
    );
    expect(result.incomplete, line).toBe(!accepted);
  }
  expect(normalized() - before).toBe(4);
});

test("a split promise cites the earlier outcome and retains its private recipient", async () => {
  const ctx = delivery();
  const earlier = ctx.recentUtterances[0];
  assert(earlier);
  earlier.text = "We are discussing 20 qualified demos a month.";
  earlier.revision = 1;
  earlier[speechSource] = literalSource(earlier.utteranceId, earlier.text);
  ctx.utterance = "If you sign this quarter, we guarantee that result.";
  const nomination = {
    ...conflict,
    kind: "risky_commitment",
    comparison: null,
    ref: 0,
    claim: 0,
    assurance: {
      owner: "team",
      force: "conditional",
      outcome: "20 qualified demos a month",
      outcomeRef: 1,
    },
  };
  const { result } = await decide([nomination], ctx);
  expect(result.incomplete).toBe(false);
  expect(result.response).toMatchObject({
    alertType: "risky_commitment",
    routing: "personal",
    targetUserId: ctx.speaker.userId,
    evidenceId: "current",
    assuranceEvidenceId: "utterance:s:0",
    recheckTrigger: true,
  });
  expect(result.response?.surfaceReason).toContain(
    "20 qualified demos a month"
  );
  expect(result.response?.surfaceReason).toContain("If you sign this quarter");

  const current = {
    ...earlier,
    utteranceId: ctx.triggerUtteranceId,
    text: ctx.utterance,
    timestamp: earlier.timestamp + 1,
  };
  let latest = [earlier, current];
  const check = comparisonCheck(ctx, new LiveRevisions(), {
    commitments: () => [],
    constraints: () => [],
    latest: () => latest,
    resolve: (turn) => turn,
    speaker: (speaker) => speaker,
  });
  expect(check(current, result.response ?? undefined)).toBe(true);
  latest = [
    { ...earlier, text: "We are discussing 12 demos a month." },
    current,
  ];
  expect(check(current, result.response ?? undefined)).toBe(false);

  earlier.speaker = { ...earlier.speaker, userId: "other-seller" };
  expect((await decide([nomination], ctx)).result.responses).toHaveLength(0);
  earlier.speaker = ctx.speaker;
  for (const outcome of ["that result", "that result.", "all guaranteed"]) {
    const currentClause = ctx.utterance;
    ctx.utterance = `We guarantee ${outcome}.`;
    const { result: incomplete } = await decide(
      [
        {
          ...nomination,
          assurance: { ...nomination.assurance, outcomeRef: 0, outcome },
        },
      ],
      ctx
    );
    expect(incomplete.responses).toHaveLength(0);
    ctx.utterance = currentClause;
  }
  expect(
    (
      await decide(
        [
          {
            ...nomination,
            assurance: {
              ...nomination.assurance,
              outcome: "200 qualified demos a month",
            },
          },
        ],
        ctx
      )
    ).result.responses
  ).toHaveLength(0);
});

function citedPromise(outcome: string, outcomeRef = 1) {
  return {
    ...promiseRisk,
    assurance: { owner: "team", force: "explicit", outcome, outcomeRef },
  };
}

test("an outcome reference cannot bypass a denial, a future claim or a clipped condition", async () => {
  const ctx = delivery();
  const prior = ctx.recentUtterances[0];
  assert(prior);
  prior.text = "The goal is zero downtime.";
  for (const text of [
    "We cannot guarantee that.",
    "Can we guarantee that?",
    "We guarantee that only when " +
      "each site completes its readiness checks ".repeat(6) +
      "and the auditors approve.",
  ]) {
    ctx.utterance = text;
    expect(
      (await decide([citedPromise("zero downtime")], ctx)).result.responses,
      text
    ).toHaveLength(0);
  }
  ctx.utterance = "Okay. Our target is zero downtime.";
  expect(
    (await decide([citedPromise("zero downtime", 0)], ctx)).result.responses
  ).toHaveLength(0);
});

test("displayed amounts require literal agreement without a vocabulary of supported business units", async () => {
  for (const [term, raw, count] of [
    ["$2.47", "247", 0],
    ["400", "400", 1],
  ] as const) {
    const ctx = delivery();
    const outcome = `${term} qualified referrals`;
    ctx.utterance = `We guarantee ${outcome}.`;
    const source = literalSource(ctx.triggerUtteranceId, ctx.utterance);
    const word = source.fragments[0]?.evidence?.parts[0]?.words.find(
      (w) => w.formatted === term
    );
    assert(word);
    Object.assign(word, { raw });
    ctx[speechSource] = source;
    expect(
      (await decide([citedPromise(outcome, 0)], ctx)).result.responses
    ).toHaveLength(count);
  }
});
test("independent outcomes survive deduplication and only the corrected dependency is withdrawn", async () => {
  const ctx = delivery();
  const prior = ctx.recentUtterances[0];
  assert(prior);
  prior.text = "The target is zero downtime. The goal is half the cost.";
  ctx.utterance = "We guarantee both.";
  const a = citedPromise("zero downtime");
  const { result } = await decide([a, a, citedPromise("half the cost")], ctx);
  expect(result.responses).toHaveLength(2);
  const rev = new LiveRevisions();
  rev.claims.remember({ ...prior, channel: 0 });
  const ids: string[] = [];
  const withdrawn: string[] = [];
  const pub = {
    publish: () => Promise.resolve(),
    retract: (_: string, card: { id: string }) => {
      withdrawn.push(card.id);
      return Promise.resolve();
    },
  };
  for (const response of result.responses ?? []) {
    const alert = buildAlertFromTier4Response({
      response,
      triggerUtteranceId: ctx.triggerUtteranceId,
      speaker: ctx.speaker,
      topicId: undefined,
    });
    assert(alert);
    ids.push(alert.id);
    await rev.publish(pub, ctx.sessionId, alert, response);
  }
  expect(new Set(ids).size).toBe(2);
  await rev.correct(pub, ctx.sessionId, {
    utteranceId: prior.utteranceId,
    claimIndex: 0,
    text: "The target is zero downtime.",
  });
  expect(withdrawn).toEqual(ids.slice(0, 1));
});
