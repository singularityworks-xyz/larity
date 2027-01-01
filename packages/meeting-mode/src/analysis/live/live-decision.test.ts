import { describe, expect, test } from "bun:test";
import { buildDecisionAlert, LiveDecisionAnalyzer } from "./live-decision";
import { context } from "./live-decision.fixture";

describe("bounded alert decisions", () => {
  test("builds an attributed contradiction from an existing evidence ID", () => {
    const alert = buildDecisionAlert(context(), {
      alertType: "self_contradiction",
      confidence: 0.95,
      severity: "high",
      evidenceId: "utterance:s:0",
    });
    expect(alert?.routing).toBe("personal");
    expect(alert?.targetUserId).toBe("ada");
    expect(alert?.surfaceReason).toContain("delivery in May");
    expect(alert?.suggestion).toContain("commitment");
  });

  test("rejects invented references and false speaker attribution", () => {
    const ctx = context();
    const decision = {
      alertType: "self_contradiction" as const,
      confidence: 0.99,
      severity: "high" as const,
      evidenceId: "invented",
    };
    expect(buildDecisionAlert(ctx, decision)).toBeNull();
    const earlier = ctx.recentUtterances[0];
    if (earlier) {
      earlier.speaker = {
        ...earlier.speaker,
        userId: undefined,
        speakerId: "other",
      };
    }
    ctx.speaker = { ...ctx.speaker, userId: undefined };
    expect(
      buildDecisionAlert(ctx, { ...decision, evidenceId: "utterance:s:0" })
    ).toBeNull();
  });

  test("does not label another team's statement as the speaker's own", () => {
    const ctx = context();
    const earlier = ctx.recentUtterances[0];
    if (earlier) {
      earlier.speaker = {
        ...earlier.speaker,
        userId: "bea",
        speakerId: "other-team",
      };
    }
    const alert = buildDecisionAlert(ctx, {
      alertType: "team_inconsistency",
      confidence: 0.9,
      severity: "high",
      evidenceId: "utterance:s:0",
    });
    expect(alert?.routing).toBe("shared");
  });

  test("compact provider returns no extraction and rejects unsafe output", async () => {
    const ctx = context();
    const analyzer = new LiveDecisionAnalyzer({
      grouped: false,
      invoke: () =>
        Promise.resolve({
          text: JSON.stringify({
            alertType: "self_contradiction",
            severity: "high",
            confidence: 0.95,
            evidenceId: "utterance:s:0",
          }),
          classification: null,
          response: null,
          promptTokens: 10,
          completionTokens: 5,
        }),
    });
    const result = await analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
    expect(analyzer.requiresClassification).toBe(true);
    expect(result.classification).toBeNull();
    expect(result.response?.alertType).toBe("self_contradiction");
  });
});

test("only material risks with valid evidence can surface", () => {
  const ctx = context();
  const decision = {
    alertType: "policy_violation" as const,
    confidence: 0.99,
    severity: "critical" as const,
    evidenceId: "current",
  };
  expect(buildDecisionAlert(ctx, decision)).toBeNull();
  ctx.relevantConstraints.push({
    id: "nda",
    source: "preloaded",
    type: "legal",
    topicIds: [],
    confidence: 1,
    value: "Do not disclose pricing",
  });
  expect(
    buildDecisionAlert(ctx, { ...decision, evidenceId: "constraint:nda" })
      ?.routing
  ).toBe("shared");
  for (const alertType of [
    "missing_clarity",
    "tone_warning",
    "client_disengagement",
    "undiscussed_agenda",
    "pressure_detected",
  ] as const) {
    expect(buildDecisionAlert(ctx, { ...decision, alertType })).toBeNull();
  }
  expect(
    buildDecisionAlert(ctx, {
      ...decision,
      alertType: "risky_commitment",
      severity: "low",
    })
  ).toBeNull();
  ctx.speaker.userId = undefined;
  expect(
    buildDecisionAlert(ctx, { ...decision, alertType: "risky_commitment" })
  ).toBeNull();
});

test("two unknown voices do not prove a client backtracked", () => {
  const ctx = context();
  const anonymous = {
    ...ctx.speaker,
    userId: undefined,
    type: "EXTERNAL" as const,
    speakerId: "spk_1999",
    confidence: 0,
  };
  ctx.speaker = anonymous;
  const prior = ctx.recentUtterances[0];
  if (!prior) {
    throw new Error("Missing fixture");
  }
  prior.speaker = anonymous;
  expect(
    buildDecisionAlert(ctx, {
      alertType: "client_backtrack",
      confidence: 1,
      severity: "critical",
      evidenceId: "utterance:s:0",
    })
  ).toBeNull();
});

describe("Ember live evidence", () => {
  const evaluate = async (
    evidenceId: string,
    alertType = "self_contradiction"
  ) => {
    const ctx = context();
    let request = "";
    const analyzer = new LiveDecisionAnalyzer({
      grouped: false,
      provider: "meta",
      invoke: (prompt) => {
        request = prompt;
        return Promise.resolve({
          text: JSON.stringify({
            alertType,
            severity: "high",
            confidence: 0.96,
            evidenceId,
          }),
          promptTokens: 100,
          completionTokens: 30,
        });
      },
    });
    const result = await analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
    return { request: JSON.parse(request), result };
  };
  test("keeps the current statement separate from historical risks and restores the prior speaker", async () => {
    const { request, result } = await evaluate("1");
    expect(request.CURRENT.text).toBe("We cannot deliver until June");
    expect(request.history.map((row: { text: string }) => row.text)).toEqual([
      "We promise delivery in May",
    ]);
    expect(result.response?.surfaceReason).toContain("delivery in May");
    expect(result.response?.targetUserId).toBe("ada");
    expect(result.promptTokens).toBe(100);
  });
  test("rejects current, noncanonical and unknown references for contradictions", async () => {
    for (const id of ["0", "01", "1e0", "20", "-1", "utterance:s:0"]) {
      expect((await evaluate(id)).result.response).toBeNull();
    }
  });
  test("a prior utterance cannot authorize a policy warning", async () => {
    expect(
      (await evaluate("1", "policy_violation")).result.response
    ).toBeNull();
  });
});

test("repair references resolve only to canonical earlier utterance IDs", async () => {
  for (const id of ["1", "01", "0", "2", "1e0", null]) {
    const ctx = context();
    ctx.utterance = "Sorry, I meant 8%.";
    const analyzer = new LiveDecisionAnalyzer({
      grouped: false,
      provider: "meta",
      invoke: () =>
        Promise.resolve({
          text: JSON.stringify({
            alertType: "none",
            severity: "low",
            confidence: 1,
            evidenceId: null,
            corrects: id,
          }),
          promptTokens: 1,
          completionTokens: 1,
        }),
    });
    const result = await analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
    expect(result.correctedUtteranceId).toBe(id === "1" ? "s:0" : undefined);
  }
});

describe("independent claim decisions", () => {
  function evaluateBatch(
    risks: unknown[],
    provider: "meta" | "gemini" = "meta"
  ) {
    const ctx = context();
    ctx.utterance = "We cannot deliver until June. Give the hotel 15% off.";
    ctx.relevantConstraints = [
      {
        id: "preloaded-guardrail-rate",
        type: "policy",
        value: "Discount approval: No discounts above 10%",
        source: "preloaded",
        severity: "BLOCK",
        confidence: 1,
        topicIds: [],
      },
    ];
    const analyzer = new LiveDecisionAnalyzer({
      provider,
      grouped: true,
      invoke: async () => ({
        text: JSON.stringify({ risks }),
        promptTokens: 45,
        completionTokens: 18,
      }),
    });
    return analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
  }
  const date = {
    kind: "self_contradiction",
    severity: "high",
    confidence: 0.96,
    claim: 0,
    ref: 1,
  };
  const discount = {
    kind: "policy_violation",
    severity: "critical",
    confidence: 0.95,
    claim: 1,
    ref: 2,
  };
  test("keeps distinct claims and evidence without leaking a personal sibling", async () => {
    for (const provider of ["gemini", "meta"] as const) {
      const result = await evaluateBatch([date, discount], provider);
      expect(result.responses?.map((r) => r.alertType)).toEqual([
        "self_contradiction",
        "policy_violation",
      ]);
      expect(result.responses?.[0]).toMatchObject({
        routing: "personal",
        targetUserId: "ada",
        claimIndex: 0,
      });
      expect(result.responses?.[1]).toMatchObject({
        routing: "shared",
        claimIndex: 1,
      });
      expect(result.responses?.[1]?.surfaceReason).not.toContain("June");
      expect(result.responses?.[0]?.surfaceReason).not.toContain("hotel");
      expect(result.promptTokens).toBe(45);
    }
  });
  test("isolates malformed, duplicate, out-of-bounds and unsupported siblings", async () => {
    const result = await evaluateBatch([
      date,
      date,
      { ...discount, claim: 2 },
      { ...discount, ref: 0 },
      { ...date, confidence: 0.25 },
      { kind: "invented" },
    ]);
    expect(result.responses?.map((r) => r.alertType)).toEqual([
      "self_contradiction",
    ]);
    expect(result.incomplete).toBe(true);
  });
  test("keeps separate statements of the same kind and rejects forged references", async () => {
    const promise = { ...date, kind: "risky_commitment", ref: 0 };
    const result = await evaluateBatch([
      promise,
      { ...promise, claim: 1 },
      { ...promise, ref: 1 },
    ]);
    expect(result.responses?.map((r) => r.claimIndex)).toEqual([0, 1]);
    expect(result.incomplete).toBe(true);
  });
  test("reports capacity overflow instead of treating a truncated list as complete", async () => {
    const result = await evaluateBatch(new Array(15).fill(date));
    expect(result.incomplete).toBe(true);
    expect(result.responses).toHaveLength(1);
  });
});

test("only confirms explicit corrections of retrieved claims with a complete validated decision", async () => {
  const candidate = {
    utteranceId: "s:0",
    claimIndex: 1,
    text: "Give the hotel an 18% discount.",
  };
  for (const [body, valid] of [
    [{ risks: [], corrects: [{ target: 0, confidence: 0.95 }] }, true],
    [{ risks: [], corrects: [{ target: 1, confidence: 0.95 }] }, false],
    [{ risks: [], corrects: [{ target: 0, confidence: 0.3 }] }, false],
    [
      {
        risks: [{ kind: "invalid" }],
        corrects: [{ target: 0, confidence: 1 }],
      },
      false,
    ],
    [{ risks: [] }, false],
    [{ risks: [], corrects: [{ target: -1, confidence: 1 }] }, false],
  ] as const) {
    const ctx = context();
    ctx.utterance = "Correction, I meant an 8% discount for the hotel.";
    ctx.correctionCandidates = [candidate];
    let asked = false;
    const analyzer = new LiveDecisionAnalyzer({
      grouped: true,
      provider: "meta",
      invoke: (prompt, _signal, revision) => {
        asked =
          revision &&
          prompt.includes(candidate.text) &&
          !prompt.includes(candidate.utteranceId);
        return Promise.resolve({
          text: JSON.stringify(body),
          promptTokens: 10,
          completionTokens: 10,
        });
      },
    });
    const result = await analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
    expect(asked).toBe(true);
    expect(result.corrections ?? []).toEqual(valid ? [candidate] : []);
  }
});

test("grouped requests share opaque speaker references without exposing internal IDs, names or duplicate state", async () => {
  const ctx = context();
  const turn = ctx.recentUtterances[0];
  if (!turn) {
    throw new Error("missing fixture");
  }
  ctx.speaker = {
    ...ctx.speaker,
    speakerId: "diarizer-person-a",
    userId: "raw-id-for-first-account",
    name: "Confidential Name",
  };
  ctx.recentUtterances = [
    { ...turn, speaker: { ...ctx.speaker, speakerId: "earlier-diarizer" } },
    {
      ...turn,
      utteranceId: "t2",
      speaker: { ...ctx.speaker, userId: "raw-id-for-another-account" },
    },
    {
      ...turn,
      utteranceId: "t3",
      speaker: {
        ...ctx.speaker,
        userId: undefined,
        type: "EXTERNAL",
        confidence: 0,
      },
    },
  ];
  let request = "";
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    provider: "meta",
    invoke: (prompt) => {
      request = prompt;
      return Promise.resolve({
        text: JSON.stringify({
          risks: [
            {
              kind: "self_contradiction",
              ref: 1,
              claim: 0,
              severity: "high",
              confidence: 1,
            },
          ],
        }),
        promptTokens: 10,
        completionTokens: 2,
      });
    },
  });
  const result = await analyzer.analyze(
    ctx,
    { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  expect(request).not.toContain("Confidential Name");
  expect(request).not.toContain("raw-id");
  expect(request).not.toContain("diarizer");
  const { history, CURRENT } = JSON.parse(request);
  expect(history.map((e: { text: string }) => e.text)).toEqual(
    ctx.recentUtterances.map((e) => e.text)
  );
  expect(history[0].speaker).toBe(CURRENT.speaker);
  expect(history[1].speaker).not.toBe(CURRENT.speaker);
  expect(history[2].speaker).toContain("UNKNOWN");
  expect(result.responses?.[0]?.targetUserId).toBe(ctx.speaker.userId);
});

test("unverified system audio alone cannot establish a client request for extra scope", () => {
  const ctx = context();
  ctx.speaker = {
    ...ctx.speaker,
    type: "EXTERNAL",
    userId: undefined,
    confidence: 0,
  };
  const choice = {
    alertType: "scope_creep" as const,
    confidence: 1,
    severity: "high" as const,
    evidenceId: "utterance:s:0",
  };
  expect(buildDecisionAlert(ctx, choice)).toBeNull();
  ctx.speaker.confidence = 1;
  expect(buildDecisionAlert(ctx, choice)?.routing).toBe("shared");
});

describe("bounded retries on urgent live decisions", () => {
  function exercise(
    error: Error,
    options: {
      priority?: boolean;
      repeat?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {}
  ) {
    const ctx = context();
    let attempts = 0;
    const analyzer = new LiveDecisionAnalyzer({
      provider: "meta",
      grouped: true,
      timeoutMs: options.timeoutMs ?? 3500,
      invoke: () => {
        attempts++;
        if (options.repeat || attempts === 1) {
          return Promise.reject(error);
        }
        return Promise.resolve({
          text: '{"risks":[]}',
          promptTokens: 76,
          completionTokens: 8,
        });
      },
    });
    const run = () =>
      analyzer.analyze(
        ctx,
        {
          utterance: ctx.utterance,
          speaker: ctx.speaker,
          recentSameSpeaker: [],
        },
        options.signal ?? new AbortController().signal,
        options.priority === false ? undefined : { urgent: true }
      );
    return { run, attempts: () => attempts };
  }
  const unavailable = Object.assign(new Error("unavailable"), { status: 503 });
  test("one transient refusal can succeed in the original deadline with only returned usage", async () => {
    const call = exercise(unavailable);
    const result = await call.run();
    expect(call.attempts()).toBe(2);
    expect(result.incomplete).not.toBe(true);
    expect(result.promptTokens).toBe(76);
    expect(result.completionTokens).toBe(8);
  });
  test("failed retries still mark the evaluation incomplete for durable recovery", async () => {
    const call = exercise(Object.assign(new Error("busy"), { status: 429 }), {
      repeat: true,
    });
    expect((await call.run()).incomplete).toBe(true);
    expect(call.attempts()).toBe(2);
  });
  test("never retries ordinary or background work, invalid requests, quota exhaustion, or an insufficient deadline", async () => {
    for (const call of [
      exercise(unavailable, { priority: false }),
      exercise(unavailable, { timeoutMs: 400 }),
      exercise(Object.assign(new Error("bad auth"), { status: 401 })),
      exercise(
        Object.assign(new Error("quota"), {
          status: 429,
          code: "insufficient_quota",
        })
      ),
      exercise(
        Object.assign(new Error("overloaded"), {
          status: 503,
          headers: new Headers({ "x-should-retry": "false" }),
        })
      ),
      exercise(new SyntaxError("bad JSON")),
    ]) {
      expect((await call.run()).incomplete).toBe(true);
      expect(call.attempts()).toBe(1);
    }
  });
  test("honors provider cooldown on subsequent work when a live retry cannot fit", async () => {
    const call = exercise(
      Object.assign(new Error("busy"), {
        status: 429,
        headers: new Headers({ "Retry-After": "8" }),
      })
    );
    expect((await call.run()).incomplete).toBe(true);
    expect((await call.run()).incomplete).toBe(true);
    expect(call.attempts()).toBe(1);
  });
  test("aborting a meeting during backoff prevents the delayed provider invocation", async () => {
    const controller = new AbortController();
    const call = exercise(unavailable, { signal: controller.signal });
    const pending = call.run();
    setTimeout(() => controller.abort(), 15);
    expect((await pending).incomplete).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(call.attempts()).toBe(1);
  });
});

describe("effective periods in raw contradiction evidence", () => {
  function evaluate(prior: string, current: string, external = true) {
    const ctx = context();
    if (external) {
      ctx.speaker = {
        ...ctx.speaker,
        type: "EXTERNAL",
        userId: undefined,
        isCurrentUser: false,
      };
    }
    ctx.utterance = current;
    ctx.recentUtterances = ctx.recentUtterances.map((turn) => ({
      ...turn,
      text: prior,
      speaker: ctx.speaker,
    }));
    const analyzer = new LiveDecisionAnalyzer({
      provider: "meta",
      grouped: true,
      invoke: () =>
        Promise.resolve({
          text: JSON.stringify({
            risks: [
              {
                kind: external ? "client_backtrack" : "self_contradiction",
                severity: "high",
                confidence: 0.99,
                claim: 0,
                ref: 1,
              },
            ],
          }),
          promptTokens: 33,
          completionTokens: 16,
        }),
    });
    return analyzer.analyze(
      ctx,
      { utterance: current, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
  }
  test("reporting what we measure is not by itself a change of terms", async () => {
    for (const [prior, current] of [
      [
        "We use two names instead of the taxonomy.",
        "We do have PIs on the raw number of contributions,.",
      ],
      [
        "The dashboard shows monthly totals.",
        "We have metrics for the retention rate.",
      ],
      [
        "I was explaining how the categories are named.",
        "We have performance indicators on response times.",
      ],
    ] as const) {
      const result = await evaluate(prior, current);
      expect(result.responses).toEqual([]);
      expect(result.incomplete).not.toBe(true);
    }
  });

  test("a metric coverage claim can contradict a denial, restriction or commitment", async () => {
    for (const [prior, current] of [
      ["We have no metrics on refunds.", "We have metrics on refunds."],
      ["We only track invoices.", "We have KPIs for retention."],
      ["Refund tracking is missing.", "We do have indicators for refunds."],
      ["We promised to stop tracking refunds.", "We have metrics for refunds."],
      ["We track five KPIs.", "We have KPIs for just three teams."],
      [
        "We report the response time.",
        "We have metrics on response times, but we refuse to share them.",
      ],
    ] as const) {
      expect((await evaluate(prior, current)).response?.alertType).toBe(
        "client_backtrack"
      );
    }
  });

  test("a reported history and a later target can both be true", async () => {
    for (const [old, current] of [
      [
        "Historically, we raised the threshold to twelve after demand grew.",
        "Eight is the goal going forward.",
      ],
      [
        "Last quarter we charged twenty dollars per seat.",
        "The current price is fifteen dollars per seat.",
      ],
      ["We used to ship in three days.", "We now ship within two days."],
      [
        "The old target was 50 percent.",
        "From now on the target is 55 percent.",
      ],
    ] as const) {
      for (const external of [true, false]) {
        const result = await evaluate(old, current, external);
        expect(result.responses).toEqual([]);
        expect(result.incomplete).not.toBe(true);
      }
    }
  });
  test("a statement of shared understanding does not reverse an earlier factual explanation", async () => {
    const prior =
      "We report both conversion and retention as quarterly metrics.";
    for (const current of [
      "That is my understanding too.",
      "That's my reading as well.",
      "Their explanation matches my understanding.",
      "Alex’s reasoning is my my understanding as well.",
    ]) {
      for (const external of [true, false]) {
        const result = await evaluate(prior, current, external);
        expect(result.responses).toEqual([]);
        expect(result.incomplete).not.toBe(true);
      }
    }
  });

  test("a change of position or a concrete condition still receives review", async () => {
    for (const [prior, current] of [
      ["I reject that interpretation.", "That is my understanding too."],
      ["That was never my understanding.", "That’s my understanding."],
      ["Only a fixed fee was acceptable.", "That is not my understanding."],
      ["We agreed to the lower fee.", "That is my understanding too."],
      [
        "We need access in August.",
        "My understanding is we can wait until October.",
      ],
      [
        "We deliver in July.",
        "That is my understanding only if we ship in September.",
      ],
      [
        "We can only offer a fixed rate.",
        "That is my understanding, but I need a variable rate.",
      ],
    ] as const) {
      expect((await evaluate(prior, current)).response?.alertType).toBe(
        "client_backtrack"
      );
    }
  });
  test("a new statement can still violate an active agreement or deny a prior fact", async () => {
    for (const [old, current] of [
      [
        "Last quarter we signed a fixed price of twenty dollars through December.",
        "The current price is fifteen dollars per seat.",
      ],
      [
        "Historically the fee was high. We agreed to hold it at eight through June.",
        "Going forward I will charge twelve.",
      ],
      ["We used to ship in three days.", "We never shipped in three days."],
      [
        "We accepted these terms yesterday.",
        "I now refuse to accept these terms.",
      ],
      [
        "Last year the target was twenty. This year the target is thirty.",
        "The current target is thirty-five.",
      ],
      ["We promise delivery in May.", "We now cannot deliver before June."],
    ] as const) {
      expect((await evaluate(old, current)).response?.alertType).toBe(
        "client_backtrack"
      );
    }
  });
});

test("paired prompts identify fallback attribution without exposing the host account", async () => {
  const ctx = context();
  ctx.speaker = { ...ctx.speaker, diarizationIndices: [999] };
  let payload = "";
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    paired: true,
    provider: "meta",
    invoke: (prompt) => {
      payload = prompt;
      return Promise.resolve({
        text: '{"risks":[]}',
        promptTokens: 1,
        completionTokens: 1,
      });
    },
  });
  await analyzer.analyze(
    ctx,
    { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  expect(JSON.parse(payload).CURRENT).toMatchObject({
    speaker: "TEAM1",
    speakerAttribution: "unverified",
  });
  expect(payload).not.toContain(ctx.speaker.userId ?? "missing-account");
});

test("paired pricing does not turn into a disclosure even when nominated by the model", async () => {
  const ctx = context();
  ctx.utterance = "The package is $950 a month. Ads are another $400.";
  ctx.recentUtterances = [];
  ctx.tier1Result.pricingHit = true;
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    paired: true,
    provider: "meta",
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify({
          risks: [
            {
              kind: "information_risk",
              severity: "high",
              confidence: 0.99,
              ref: 0,
              claim: 1,
              assurance: null,
              comparison: null,
            },
          ],
        }),
        promptTokens: 10,
        completionTokens: 5,
      }),
  });
  const result = await analyzer.analyze(
    ctx,
    { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  expect(result.responses).toEqual([]);
  expect(result.incomplete).toBe(false);
});
