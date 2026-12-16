import { describe, expect, mock, test } from "bun:test";
import type { Tier2Input } from "../../types";
import { requestClefTier2 } from "./clef";

const accountId = "0123456789abcdef0123456789abcdef";
const token = "example-cloudflare-token";
const input: Tier2Input = {
  utterance: "What does the package cost now?",
  recentSameSpeaker: ["You changed the scope yesterday."],
  speaker: {
    confidence: 1,
    diarizationIndices: [5],
    isCurrentUser: false,
    name: "Example speaker",
    speakerId: "example-speaker-id",
    type: "EXTERNAL",
  },
  knownClientMembers: [{ id: "member-id", name: "Example member" }],
  topicLabel: "Implementation",
  structuralPricingCue: true,
};

const riskProbabilities = {
  unconditional_promise: 0,
  underestimation: 0.1,
  open_scope: 0.2,
  vague_deadline: 0.3,
  vague_ownership: 0.4,
  scope_creep: 0.5,
  pressure: 0.6,
  timeline_risk: 0.7,
  backtracking: 0.8,
  disclosure: 0.9,
  compliance: 1,
  manipulation: 0.11,
  escalation: 0.12,
  pricing_discussed: 0.13,
};

const result = {
  model: "clef-flash",
  answers: {
    intent: {
      type: "choice",
      choice: "question",
      probabilities: { question: 0.79, general: 0.21 },
      confidence: 0.92,
    },
    commitment_type: {
      type: "choice",
      choice: "none",
      probabilities: { none: 0.97, price: 0.03 },
      confidence: 0.99,
    },
    tone: {
      type: "choice",
      choice: "neutral",
      probabilities: { neutral: 0.88, hesitant: 0.12 },
      confidence: 0.95,
    },
    ...Object.fromEntries(
      Object.entries(riskProbabilities).map(([id, noul]) => [
        id,
        { type: "noul", noul },
      ])
    ),
  },
  usage: { input_tokens: 240, output_tokens: 20 },
};

function mockRequest(
  implementation: (...args: Parameters<typeof fetch>) => Promise<Response>
) {
  return Object.assign(mock(implementation), {
    preconnect: mock(() => undefined),
  });
}

function classify(
  request: typeof fetch,
  signal = new AbortController().signal
) {
  return requestClefTier2(input, signal, { accountId, token, request });
}

describe("requestClefTier2", () => {
  test("sends a single Workers AI request with classification context", async () => {
    const request = mockRequest(async () =>
      Response.json({ success: true, result })
    );
    const signal = new AbortController().signal;

    await classify(request, signal);

    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0] ?? [];
    expect(url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/cloudflare/clef-flash`
    );
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBe(signal);
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${token}`);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "clef-flash",
      state: {
        utterance: input.utterance,
        recentSameSpeaker: input.recentSameSpeaker,
        speakerType: "EXTERNAL",
        topicLabel: input.topicLabel,
        structuralPricingCue: true,
      },
      questions: {
        intent: expect.objectContaining({
          type: "choice",
          criteria: expect.objectContaining({ commitment: expect.any(String) }),
        }),
        commitment_type: expect.objectContaining({
          type: "choice",
          criteria: expect.objectContaining({ none: expect.any(String) }),
        }),
        tone: expect.objectContaining({
          type: "choice",
          criteria: expect.objectContaining({ neutral: expect.any(String) }),
        }),
        ...Object.fromEntries(
          Object.keys(riskProbabilities).map((id) => [
            id,
            { type: "noul", instructions: expect.any(String) },
          ])
        ),
        scope_creep: {
          type: "noul",
          instructions: expect.stringContaining("expands agreed deliverables"),
        },
      },
    });
  });

  test("returns winning-option probabilities, raw risk scores, and token counts", async () => {
    const request = mockRequest(async () =>
      Response.json({ success: true, result, errors: [], messages: [] })
    );

    const outcome = await classify(request);

    expect(outcome).toEqual({
      labels: {
        intent: { value: "question", probability: 0.79 },
        commitmentType: { value: null, probability: 0.97 },
        tone: { value: "neutral", probability: 0.88 },
        riskProbabilities,
      },
      promptTokens: 240,
      completionTokens: 20,
    });
  });

  test("returns an explicit commitment type", async () => {
    const request = mockRequest(async () =>
      Response.json({
        success: true,
        result: {
          ...result,
          answers: {
            ...result.answers,
            commitment_type: {
              type: "choice",
              choice: "price",
              probabilities: { none: 0.03, price: 0.97 },
            },
          },
        },
      })
    );

    const outcome = await classify(request);

    expect(outcome.labels.commitmentType).toEqual({
      value: "price",
      probability: 0.97,
    });
  });

  test("propagates cancellation without exposing the abort reason", async () => {
    const controller = new AbortController();
    const request = mockRequest(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        })
    );
    const pending = classify(request, controller.signal);

    controller.abort(new Error(input.utterance));

    await expect(pending).rejects.toMatchObject({
      name: "AbortError",
      message: "Clef Tier 2 request aborted",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("skips fetch when the signal is already aborted", async () => {
    const request = mockRequest(async () => Response.json({ success: true }));

    await expect(
      classify(request, AbortSignal.abort(input.utterance))
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(request).not.toHaveBeenCalled();
  });

  test("reports an HTTP failure without surfacing the body or retrying", async () => {
    const request = mockRequest(
      async () => new Response(`${token} ${input.utterance}`, { status: 503 })
    );

    await expect(classify(request)).rejects.toMatchObject({
      message: "Clef Tier 2 returned HTTP 503",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("reports a transport failure without exposing network error details", async () => {
    const request = mockRequest(() => {
      throw new Error(`${accountId} ${token} ${input.utterance}`);
    });

    await expect(classify(request)).rejects.toMatchObject({
      message: "Clef Tier 2 request failed",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  test("sanitizes malformed JSON in a successful HTTP response", async () => {
    const request = mockRequest(async () => new Response(input.utterance));

    await expect(classify(request)).rejects.toMatchObject({
      message: "Clef Tier 2 returned an invalid response",
    });
  });

  test.each([
    ["a failed wrapper", { success: false, errors: [{ message: token }] }],
    [
      "an unknown choice",
      {
        success: true,
        result: {
          ...result,
          answers: {
            ...result.answers,
            tone: { ...result.answers.tone, choice: input.utterance },
          },
        },
      },
    ],
    [
      "a missing winning probability",
      {
        success: true,
        result: {
          ...result,
          answers: {
            ...result.answers,
            intent: { ...result.answers.intent, probabilities: { general: 1 } },
          },
        },
      },
    ],
    [
      "a missing risk answer",
      {
        success: true,
        result: {
          ...result,
          answers: { ...result.answers, pressure: undefined },
        },
      },
    ],
    [
      "an invalid risk probability",
      {
        success: true,
        result: {
          ...result,
          answers: { ...result.answers, pressure: { type: "noul", noul: 1.1 } },
        },
      },
    ],
    [
      "an invalid token count",
      {
        success: true,
        result: { ...result, usage: { ...result.usage, output_tokens: -1 } },
      },
    ],
  ])("sanitizes %s", async (_reason, payload) => {
    const request = mockRequest(async () => Response.json(payload));

    await expect(classify(request)).rejects.toMatchObject({
      message: "Clef Tier 2 returned an invalid response",
    });
  });
});
