import { expect, test } from "bun:test";
import { CueEndpoint, completeCue } from "./cue-endpoint";
import { speakerTurns } from "./speaker-turns";
import { TranscriptAccumulator } from "./transcript-accumulator";

const voice = Buffer.alloc(32 * 32, 19);
const silence = Buffer.alloc(32 * 32);
const phrase = "Maybe it's something we can talk about separately.";
function stream() {
  const detector = new CueEndpoint();
  const feed = (buffer: Buffer, count: number) =>
    Array.from({ length: count }, () => detector.sent(buffer)).filter(Boolean)
      .length;
  feed(voice, 64);
  return { detector, feed };
}
test("only complete deferrals and handoffs can ask for an earlier provider final", () => {
  for (const text of [
    phrase,
    "We'll handle that offline.",
    "Let's revisit this another time.",
    "So, back to you, Sid.",
    "So back to you, Sid. Ten",
    "Over to you.",
    "Moving on.",
  ]) {
    expect(completeCue(text)).toBe(true);
  }
  for (const text of [
    "",
    "Can we talk about",
    "I heard this separately.",
    "Let's not discuss this later.",
    "Do not hand this back to you.",
    "I'll get back to you.",
    "I'll get back to you later",
    "We will talk about it later if we have to.",
    "Let's talk about this separately and",
    "Back to you, but",
    "Can we talk about it later?",
    "We are moving on Friday.",
    "Please don't take this offline.",
    "The quote was “let's take this offline.”",
  ]) {
    expect(completeCue(text)).toBe(false);
  }
});
test("128 ms of quiet after a fresh cue requests exactly one final", () => {
  const { detector, feed } = stream();
  expect(detector.partial(phrase, 2)).toBe(false);
  expect(feed(silence, 3)).toBe(0);
  expect(feed(silence, 1)).toBe(1);
  expect(detector.partial(phrase, 2)).toBe(false);
  expect(feed(silence, 80)).toBe(0);
  expect(detector.partial(phrase, 4.7)).toBe(false);
  feed(voice, 5);
  feed(silence, 4);
  expect(detector.partial("So back to you, Sid.", 4.9)).toBe(true);
});
test("frames can be split, a replacement partial or provider final disarms the request, and cooldown is bounded", () => {
  const { detector, feed } = stream();
  detector.partial(phrase, 2);
  expect(feed(Buffer.alloc(16 * 32), 7)).toBe(0);
  expect(feed(Buffer.alloc(16 * 32), 1)).toBe(1);
  feed(voice, 15);
  feed(silence, 4);
  expect(detector.partial(phrase, 2.7)).toBe(false);
  feed(voice, 64);
  detector.partial(phrase, 4.8);
  detector.partial("later if we have to", 4.9);
  expect(feed(silence, 8)).toBe(0);
  feed(voice, 10);
  detector.partial(phrase, 5.3);
  detector.cancel();
  expect(feed(silence, 8)).toBe(0);
});
test("ignore stale provider clocks, silence without speech, and a cue followed by more speech", () => {
  const blank = new CueEndpoint();
  blank.sent(Buffer.alloc(32_000));
  expect(blank.partial(phrase, 0.95)).toBe(false);
  const { detector, feed } = stream();
  feed(silence, 4);
  for (const t of [Number.NaN, 0.1, 1.6, 3.0]) {
    expect(detector.partial(phrase, t)).toBe(false);
  }
  feed(voice, 2);
  detector.partial(phrase, 2.2);
  feed(voice, 18);
  expect(feed(silence, 16)).toBe(0);
});

test("agenda numbers and split offline tokens survive interim formatting changes", () => {
  for (const text of [
    "So back to you, Alex. 10.",
    "Back to you 3",
    "Okay, over to you, Jo. 4",
    "Let's take this off line.",
    "We should review this in a separate discussion.",
  ]) {
    expect(completeCue(text)).toBe(true);
  }
  for (const text of [
    "Back to you, Alex. 10%.",
    "Over to you, 10 days.",
    "We should discuss this in a separate call, actually",
    "We should review this in a separate discussion if needed",
  ]) {
    expect(completeCue(text)).toBe(false);
  }
});

test("a voice resuming before quiet invalidates an armed cue", () => {
  const { detector, feed } = stream();
  detector.partial(phrase, 2);
  feed(silence, 2);
  feed(voice, 1);
  expect(feed(silence, 4)).toBe(0);
});

test("resumed speech or a replacement interim prevents a buffered cue flush", () => {
  for (const event of ["voice", "interim", "endpoint"]) {
    const { detector, feed } = stream();
    expect(detector.confirmedFinal(phrase, 2.048)).toBe(false);
    if (event === "voice") {
      feed(voice, 1);
    } else if (event === "interim") {
      detector.partial("Actually wait", 2.048);
    } else {
      detector.cancel();
    }
    expect(feed(silence, 6)).toBe(0);
  }
  const { detector, feed } = stream();
  feed(silence, 4);
  expect(detector.confirmedFinal(phrase, 1.92)).toBe(false);
});

function commercialStream() {
  const detector = new CueEndpoint({ commercial: true, transitions: false });
  for (let i = 0; i < 64; i++) {
    detector.sent(voice);
  }
  return detector;
}
const guarantee = "We guarantee installation will be complete by Friday.";
test("the independent commercial cue requests confirmation once and cannot flush a partial", () => {
  const detector = commercialStream();
  expect(detector.partial(guarantee, 2.048, 0)).toBe(false);
  for (let i = 0; i < 5; i++) {
    expect(detector.sent(silence)).toBe(false);
  }
  expect(detector.sent(silence)).toBe("request");
  expect(detector.partial(guarantee, 2.048, 0)).toBe(false);
  expect(detector.sent(silence)).toBe(false);
  const normal = stream();
  normal.feed(silence, 6);
  expect(normal.detector.partial(guarantee, 2.048, 0)).toBe(false);
});
test("commercial timing ignores ranges, exceptions, unfinished conditions and voice restarts", () => {
  for (const text of [
    phrase,
    "We guarantee delivery unless the order changes.",
    "We will charge between $100 and $200.",
    "We guarantee results if approved.",
    "We do not guarantee delivery.",
    "We guarantee delivery by",
    "We guarantee a discount of 10% to 15%.",
    "We guarantee delivery by Friday, but",
    "We guarantee delivery by Friday?",
  ]) {
    const detector = commercialStream();
    detector.partial(text, 2.048, 0);
    for (let i = 0; i < 8; i++) {
      expect(detector.sent(silence)).toBe(false);
    }
  }
  for (const revision of ["voice", "partial", "endpoint"]) {
    const detector = commercialStream();
    detector.partial(guarantee, 2.048, 0);
    detector.sent(silence);
    if (revision === "voice") {
      detector.sent(voice);
    }
    if (revision === "partial") {
      detector.partial("Unless the customer changes the order.", 2.08, 0);
    }
    if (revision === "endpoint") {
      detector.cancel();
    }
    for (let i = 0; i < 7; i++) {
      expect(detector.sent(silence)).toBe(false);
    }
  }
});

test("commercial confirmation needs a complete, single statement and restarts with fresh clock state", () => {
  const detector = commercialStream();
  detector.partial(guarantee, 2.048, 0);
  const fresh = detector.fresh();
  expect(fresh.sent(silence)).toBe(false);
  for (let i = 0; i < 64; i++) {
    fresh.sent(voice);
  }
  for (let i = 0; i < 6; i++) {
    fresh.sent(silence);
  }
  expect(
    fresh.confirmedFinal(
      "We guarantee delivery. The new range is $100.",
      2.08,
      0
    )
  ).toBe(false);
  expect(fresh.confirmedFinal(guarantee, 2.08, 0)).toBe(true);
  expect(fresh.sent(silence)).toBe(false);
});

test("commercial requests preserve spoken alternatives, conditional timing and unfinished exceptions", () => {
  for (const text of [
    "We guarantee delivery in three to five days.",
    "We will charge ten dollars to fifteen dollars.",
    "We guarantee delivery Monday through Friday.",
    "We promise delivery as long as customs clears.",
    "We guarantee delivery when your order is ready.",
    "We guarantee delivery subject.",
    "We will charge $40 excluding.",
    "We guarantee delivery barring delays.",
    "We will provide support, save for holidays.",
    "We guarantee delivery contingent upon approval.",
    "We guarantee delivery on the condition that you pay.",
    "We will charge $50, I mean $60.",
    "We will charge $15 plus.",
    "We promise delivery by Friday, correction.",
  ]) {
    for (const kind of ["partial", "confirmedFinal"] as const) {
      const detector = commercialStream();
      for (let i = 0; i < 6; i++) {
        detector.sent(silence);
      }
      expect(detector[kind](text, 2.048, 0), text).toBe(false);
    }
  }
});
test("an infinitive inside a complete promise remains eligible", () => {
  for (const text of [
    "We commit to delivering all orders by Friday.",
    "I promise to ship the package tomorrow.",
    "We will charge $100 per month.",
  ]) {
    const detector = commercialStream();
    for (let i = 0; i < 6; i++) {
      detector.sent(silence);
    }
    expect(detector.partial(text, 2.048, 0), text).toBe(true);
  }
});

test("an exclusive promise waits for the speaker's own undertaking", () => {
  for (const kind of ["partial", "confirmedFinal"] as const) {
    const detector = commercialStream();
    for (let i = 0; i < 6; i++) {
      detector.sent(silence);
    }
    for (const fragment of [
      "You would lose guaranteed uptime.",
      "No one else can guarantee uptime.",
      "No one else can guarantee uptime like we.",
      "No other vendor can guarantee uptime like they can.",
      "No one else can guarantee uptime like we can, unless.",
      "No other vendor can guarantee three to five days like we can.",
      "No one else can guarantee uptime like we can?",
      "We said no one else can guarantee uptime like we can.",
      "Nobody else can promise support as we do. Unless.",
    ]) {
      expect(detector[kind](fragment, 2.048, 0), fragment).toBe(false);
    }
    expect(
      detector[kind](
        "No other vendor can guarantee uptime like we can.",
        2.048,
        0
      )
    ).toBe(true);
  }
});

test("a normal provider final arriving behind resumed audio carries a bounded continuation hint only for complete commercial promises", () => {
  const c = commercialStream();
  const plain = stream().detector;
  for (const detector of [c, plain]) {
    for (let i = 0; i < 10; i++) {
      detector.sent(silence);
    }
    for (let i = 0; i < 4; i++) {
      detector.sent(voice);
    }
  }
  expect(c.resumedPromise(guarantee, 2.048)).toBe(true);
  expect(c.resumedPromise(guarantee, 2.496)).toBe(false);
  expect(c.resumedPromise("We cannot guarantee delivery.", 2.048)).toBe(false);
  expect(plain.resumedPromise(guarantee, 2.048)).toBe(false);
  expect(c.fresh().resumedPromise(guarantee, 2.048)).toBe(false);
});

test("a shared fallback voice cannot request or accelerate confirmation of a commercial clause", () => {
  for (const voice of [-1, 999, 1999, 2000]) {
    for (const kind of ["partial", "confirmedFinal"] as const) {
      const detector = commercialStream();
      detector[kind](guarantee, 2.048, voice);
      expect(detector.sent(Buffer.alloc(32 * 192))).toBe(false);
      expect(detector.takeRequest()).toBeUndefined();
    }
  }
});

test("ranges can wait for trailing qualifications without accelerating confirmation", () => {
  for (const text of [
    "We promise delivery in three to five days.",
    "We will charge between $100 and $200.",
    "We guarantee delivery in 3–5 days.",
  ]) {
    const c = commercialStream();
    for (let i = 0; i < 10; i++) {
      c.sent(silence);
    }
    expect(c.partial(text, 2.048, 0)).toBe(false);
    expect(c.confirmedFinal(text, 2.048, 0)).toBe(false);
    expect(c.resumedPromise(text, 2.048)).toBe(false);
    c.sent(voice);
    expect(c.resumedPromise(text, 2.048), text).toBe(true);
  }
});

test("commercial silence credit follows real sequenced PCM and is revoked permanently on any interruption", () => {
  for (const change of ["sample", "gap", "unsequenced", "socket", "partial"]) {
    const c = new CueEndpoint({ commercial: true, transitions: false });
    c.sent(voice, 0);
    for (let seq = 1; seq <= 20; seq++) {
      c.sent(silence, seq);
    }
    expect(c.silenceAfter(0.032, 999)).toBeUndefined();
    expect(c.silenceAfter(0.032, 1999)).toBeUndefined();
    const observation = c.silenceAfter(0.032, 0);
    expect(observation?.ms).toBe(640);
    c.sent(silence, 21);
    expect(observation?.ms).toBe(672);
    if (change === "sample") {
      const quiet = Buffer.alloc(1024);
      quiet.writeInt16LE(1, 1022);
      c.sent(quiet, 22);
    } else if (change === "socket") {
      c.fresh();
    } else if (change === "partial") {
      c.partial("Wait", 0.7, 0);
    } else {
      c.sent(silence, change === "gap" ? 23 : undefined);
    }
    c.sent(silence, 24);
    expect(observation?.ms).toBe(0);
  }
});

test("missing capture data, unsequenced audio and transition-only detectors give no silence credit", () => {
  for (const c of [new CueEndpoint(), commercialStream()]) {
    c.sent(voice);
    c.sent(silence);
    expect(c.silenceAfter(0.032, 0)).toBeUndefined();
  }
  const c = new CueEndpoint({ commercial: true, transitions: false });
  c.sent(voice, 0);
  c.sent(silence, 2);
  c.sent(silence, 3);
  expect(c.silenceAfter(0.032, 0)).toBeUndefined();
});

test("provider confirmation padding cannot imitate resumed speech after the last word", () => {
  const detector = commercialStream();
  for (let i = 0; i < 10; i++) {
    detector.sent(silence);
  }
  for (let i = 0; i < 4; i++) {
    detector.sent(voice);
  }
  const [turn] = speakerTurns(
    {
      transcript: guarantee,
      confidence: 1,
      words: [
        { word: "guarantee", start: 1, end: 2.048, speaker: 0, confidence: 1 },
      ],
    },
    0,
    2.496
  );
  if (!turn) {
    throw new Error("Expected one provider turn");
  }
  const accumulator = new TranscriptAccumulator();
  accumulator.append({ ...turn, confidence: 1, diarizationIndex: 0 });
  const segment = accumulator.flush();
  if (!segment) {
    throw new Error("Expected an accumulated turn");
  }
  expect(segment.start + segment.duration).toBe(2.048);
  expect(detector.resumedPromise(guarantee, 2.048)).toBe(true);
  expect(detector.resumedPromise(guarantee, segment.confirmationEnd)).toBe(
    false
  );
  for (let i = 0; i < 8; i++) {
    detector.sent(voice);
  }
  expect(detector.resumedPromise(guarantee, segment.confirmationEnd)).toBe(
    true
  );
});
