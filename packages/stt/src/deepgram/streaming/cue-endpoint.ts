// Only an endpoint hint. A provider final remains the sole source of text
// for classification, even if the interim transcript sounds complete.
const deferral =
  /\b(?:talk|address|review|discuss|handle|resolve|take|follow up|cover|revisit)\b[^.!?]{0,96}\b(?:offline|later|separately|another time)[.,!]*$/iu;
const handoff =
  /^(?:(?:and|so|okay|ok|all right|thanks|then)[, .]+){0,3}(?:back|over) to you(?:[,. ]+\p{L}[\p{L}'’-]*){0,2}[.,!]*$/iu;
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

  sent(pcm: Buffer): boolean {
    for (let start = 0; start + 1 < pcm.length; start += 1024) {
      const end = Math.min(start + 1024, pcm.length - (pcm.length % 2));
      const samples = (end - start) / 2;
      this.sentSamples += samples;
      let energy = 0;
      const threshold = quietRms ** 2 * samples;
      for (let i = start; i < end; i += 2) {
        energy += pcm.readInt16LE(i) ** 2;
        if (energy >= threshold) {
          this.lastVoiced = this.sentSamples;
          break;
        }
      }
    }
    return this.ready();
  }
  partial(text: string, endSeconds: number): boolean {
    const lag = this.sentSamples - Math.round(endSeconds * 16_000);
    this.armedUntil =
      lag >= -32 * samplesPerMs && lag <= maxLag && completeCue(text)
        ? this.sentSamples + freshness
        : -1;
    return this.ready();
  }
  cancel() {
    this.armedUntil = -1;
  }
  private ready() {
    const quiet = this.sentSamples - this.lastVoiced;
    if (
      !this.lastVoiced ||
      this.lastVoiced <= this.lastRequested ||
      this.sentSamples > this.armedUntil ||
      quiet < quietSamples ||
      quiet > 600 * samplesPerMs ||
      this.sentSamples - this.lastRequested < cooldown
    ) {
      return false;
    }
    this.lastRequested = this.sentSamples;
    this.cancel();
    return true;
  }
}
