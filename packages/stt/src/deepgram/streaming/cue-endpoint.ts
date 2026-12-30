import { exclusiveOutcome } from "../../english";
import { incrementCounter, recordHistogram } from "../../metrics";

// Only an endpoint hint. A provider final remains the sole source of text
// for classification, even if the interim transcript sounds complete.
const deferral =
  /\b(?:talk|address|review|discuss|handle|resolve|take|follow up|cover|revisit)\b[^.!?]{0,96}\b(?:off ?line|later|separately|another time|(?:a |another )?separate (?:call|meeting|discussion|conversation))[.,!]*$/iu;
const handoff =
  /^(?:(?:and|so|okay|ok|all right|thanks|then)[, .]+){0,3}(?:back|over) to you(?:[,. ]+\p{L}[\p{L}'’-]*){0,2}[.,!]*(?: +\d{1,2}\.?)?$/iu;
const transition =
  /^(?:(?:and|so|okay|ok|all right|let['’]s)[, .]+){0,3}(?:(?:moving|move) on|wrap (?:this |it )?up)[.,!]*$/iu;
const uncertain =
  /\b(?:not|never|won['’]t|cannot|but|unless|except|instead|sorry|actually|wait|if|without)\b|n['’]t\b|[?"“”]|\b(?:and|or|to|when|with|for|about|because|then|until|the)[,.!]*$/iu;

export function completeCue(text: string): boolean {
  const tail = text.slice(-240).trim();
  return (
    !uncertain.test(tail) &&
    (deferral.test(tail) || handoff.test(tail) || transition.test(tail))
  );
}

// Only bounded, punctuated English promises. No time is saved if the
// ending, a range or a conditional extension is still being dictated.
const promise =
  /^(?:we|i) (?:(?:guarantee|promise)(?: to)?|commit to|will (?:deliver|ship|charge|include|provide)) ([^.!?;]{2,190})[.!]$/iu;
const openTerm =
  /\b(?:between|depending|subject|provided|assuming|only|no|neither|nor|pending|approximately|around|about|at least|at most|from|until|before|after|either|or|and|through|when|whenever|as long as|barring|excluding|save for|contingent|on (?:the )?condition|correction|i mean(?:t)?)\b|\b(?:at|by|of|in|on|under|within|per|a|an|will|is|be|than|plus|minus)$/iu;
// The infinitive in "promise to ship" belongs to the verb. A subsequent
// "to" can separate spoken bounds even when neither amount contains digits.
const possibleRange = /\bto\b|\d[%\s]*(?:-|–|—)\s*[$€£₹]?\d/iu;
const ended = /[.!]$/u;
function commercialOutcome(text: string) {
  if (text.length > 220 || uncertain.test(text)) {
    return false;
  }
  const statement = text.trim();
  if (!ended.test(statement)) {
    return false;
  }
  return promise.exec(statement)?.[1]?.trim() ?? exclusiveOutcome(statement);
}
function commercialCue(text: string) {
  const outcome = commercialOutcome(text);
  return Boolean(
    outcome && !openTerm.test(outcome) && !possibleRange.test(outcome)
  );
}

const zeroFrame = Buffer.alloc(1024);
const samplesPerMs = 16;
const quietRms = 420;
const quietSamples = 128 * samplesPerMs;
const cooldown = 2000 * samplesPerMs;
const maxLag = 510 * samplesPerMs;
const freshness = 224 * samplesPerMs;

export class CueEndpoint {
  private sentSamples = 0;
  private lastVoiced = 0;
  private lastRequested = Number.NEGATIVE_INFINITY;
  private armedUntil = -1;

  private confirmed = false;
  private commercial = false;
  private armedPromise?: { text: string; voice: number };
  private requested?: { text: string; voice: number; invalid: boolean };

  // A request is a hint, not permission to split a resumed or revised
  // promise. Keep the confirmed words in the normal buffer on mismatch.
  takeRequest() {
    const pending = this.requested;
    this.requested = undefined;
    return pending;
  }

  revise(text: string, voice = -1) {
    if (
      this.requested &&
      (text !== this.requested.text || voice !== this.requested.voice)
    ) {
      this.requested.invalid = true;
    }
  }

  private readonly options: { commercial: boolean; transitions: boolean };
  constructor(options = { commercial: false, transitions: true }) {
    this.options = { ...options };
  }

  private nextSequence?: number;
  private zeroStart = -1;
  private observation?: { ms: number };

  revokeSilence() {
    if (this.observation) {
      this.observation.ms = 0;
      this.observation = undefined;
    }
  }

  silenceAfter(endSeconds: number, voice: number) {
    this.revokeSilence();
    const end = Math.round(endSeconds * 16_000);
    if (
      !(this.options.commercial && Number.isSafeInteger(voice)) ||
      voice < 0 ||
      voice >= 2000 ||
      voice % 1000 === 999 ||
      this.zeroStart < 0 ||
      !this.lastVoiced ||
      !(end >= this.zeroStart && end < this.sentSamples)
    ) {
      return;
    }
    this.observation = { ms: (this.sentSamples - end) / samplesPerMs };
    return this.observation;
  }

  private trackSilence(pcm: Buffer, sequence?: number) {
    if (!this.options.commercial) {
      return;
    }
    const valid =
      sequence !== undefined &&
      Number.isSafeInteger(sequence) &&
      sequence >= 0 &&
      pcm.length === 1024;
    const continuous = valid && sequence === this.nextSequence;
    this.nextSequence = valid ? sequence + 1 : undefined;
    // Only exact digital silence is eligible. Noise suppression, voice
    // thresholds and wall time cannot establish that samples were silent.
    const silent = valid && pcm.equals(zeroFrame);
    if (!(continuous && silent)) {
      this.revokeSilence();
      this.zeroStart = valid && !silent ? this.sentSamples + 512 : -1;
    } else if (this.observation) {
      this.observation.ms += 32;
    }
  }

  fresh() {
    this.revokeSilence();
    return new CueEndpoint(this.options);
  }
  sent(pcm: Buffer, sequence?: number): false | "flush" | "request" {
    this.trackSilence(pcm, sequence);
    for (let start = 0; start + 1 < pcm.length; start += 1024) {
      const end = Math.min(start + 1024, pcm.length - (pcm.length % 2));
      const samples = (end - start) / 2;
      this.sentSamples += samples;
      let energy = 0;
      const threshold = quietRms ** 2 * samples;
      for (let i = start; i < end; i += 2) {
        energy += pcm.readInt16LE(i) ** 2;
        if (energy >= threshold) {
          // A restart after a pause may qualify or retract the cue.
          if (
            this.commercial ||
            this.confirmed ||
            this.sentSamples - samples - this.lastVoiced >= 64 * samplesPerMs
          ) {
            this.cancel();
          }
          if (this.requested) {
            this.requested.invalid = true;
          }
          this.lastVoiced = this.sentSamples;
          break;
        }
      }
    }
    const action = this.confirmed ? "flush" : "request";
    return this.ready() && action;
  }

  resumedPromise(text: string, endSeconds: number) {
    return (
      this.options.commercial &&
      this.lastVoiced > Math.round(endSeconds * 16_000) + 32 * samplesPerMs &&
      // A range or condition blocks acceleration, but the speaker can
      // still qualify it after a pause. Keep that continuation eligible.
      Boolean(commercialOutcome(text))
    );
  }

  confirmedFinal(text: string, endSeconds: number, voice = -1): boolean {
    // Allow one analysis frame of rounding at the end of the last word.
    if (this.lastVoiced > Math.round(endSeconds * 16_000) + 32 * samplesPerMs) {
      this.cancel();
      return false;
    }
    return this.arm(text, endSeconds, true, voice);
  }

  partial(text: string, endSeconds: number, voice = -1): boolean {
    this.revokeSilence();
    this.revise(text, voice);
    return this.arm(text, endSeconds, false, voice);
  }

  private arm(
    text: string,
    endSeconds: number,
    confirmed: boolean,
    voice = -1
  ): boolean {
    const lag = this.sentSamples - Math.round(endSeconds * 16_000);
    this.cancel();
    // Each channel reserves index 999 for every unassigned speaker.
    const identified =
      Number.isSafeInteger(voice) &&
      voice >= 0 &&
      voice < 2000 &&
      voice % 1000 !== 999;
    const commercial =
      this.options.commercial && identified && commercialCue(text);
    if (!(commercial || (this.options.transitions && completeCue(text)))) {
      return false;
    }
    if (!(lag >= -32 * samplesPerMs && lag <= maxLag)) {
      incrementCounter("stt.cue_stale_total");
      return false;
    }
    recordHistogram("stt.cue_provider_lag_ms", Math.max(0, lag / samplesPerMs));
    incrementCounter("stt.cue_armed_total");
    if (
      commercial &&
      this.lastVoiced > Math.round(endSeconds * 16_000) + 32 * samplesPerMs
    ) {
      return false;
    }
    this.armedPromise = commercial && !confirmed ? { text, voice } : undefined;
    this.commercial = commercial;
    this.confirmed = confirmed;
    this.armedUntil = this.sentSamples + freshness;
    return this.ready();
  }
  cancel() {
    this.armedPromise = undefined;
    this.commercial = false;
    this.confirmed = false;
    this.armedUntil = -1;
  }
  private ready() {
    const quiet = this.sentSamples - this.lastVoiced;
    if (
      this.requested ||
      !this.lastVoiced ||
      this.lastVoiced <= this.lastRequested ||
      this.sentSamples > this.armedUntil ||
      quiet < (this.commercial ? 192 * samplesPerMs : quietSamples) ||
      quiet > 600 * samplesPerMs ||
      this.sentSamples - this.lastRequested < cooldown
    ) {
      return false;
    }
    recordHistogram("stt.cue_quiet_ms", quiet / samplesPerMs);
    if (this.commercial) {
      incrementCounter(
        this.confirmed
          ? "stt.commercial_buffered_total"
          : "stt.commercial_request_total"
      );
    }
    if (this.armedPromise) {
      this.requested = { ...this.armedPromise, invalid: false };
    }
    this.lastRequested = this.sentSamples;
    this.cancel();
    return true;
  }
}
