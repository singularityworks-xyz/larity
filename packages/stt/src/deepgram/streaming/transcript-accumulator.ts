const endsSentence = /[.!?।。！？]["’”')\]]*$/u;
const openTail =
  /(?:[,;:]|\b(?:and|or|if|unless|until|because|but|before|the|to|aur|lekin))\.?$/iu;
const whitespace = /\s+/u;
interface Segment {
  confidence: number;
  diarizationIndex: number;
  duration: number;
  start: number;
  text: string;
}

export class TranscriptAccumulator {
  private text = "";
  private confidence = 0;
  private count = 0;
  private start = 0;
  private end = 0;
  private diarizationIndex = -1;

  changesSpeaker(index: number) {
    return this.count > 0 && this.diarizationIndex !== index;
  }

  append(segment: Segment): string {
    this.text = this.text ? `${this.text} ${segment.text}` : segment.text;
    this.confidence += segment.confidence;
    this.count++;
    if (this.count === 1) {
      this.start = segment.start;
    }
    const end = segment.start + (segment.duration ?? 0);
    if (end > this.end) {
      this.end = end;
    }
    if (segment.diarizationIndex >= 0) {
      this.diarizationIndex = segment.diarizationIndex;
    }
    return this.text;
  }

  // Only inspect provider-final segments. Interims are revisable and never trigger a flush.
  boundary(): "sentence" | "duration" | undefined {
    if (!this.count) {
      return;
    }
    const elapsed = this.end - this.start;
    const text = this.text.trim();
    if (
      elapsed >= 2 &&
      endsSentence.test(text) &&
      !openTail.test(text) &&
      text.split(whitespace).length >= 5
    ) {
      return "sentence";
    }
    // Defer an unfinished qualifier to the next confirmed segment, until at least 14 seconds.
    if (elapsed >= 10 && (!openTail.test(text) || elapsed >= 14)) {
      return "duration";
    }
  }
  partialText(text: string): string {
    return this.text && !text.startsWith(this.text)
      ? `${this.text} ${text}`
      : text;
  }

  flush(): Segment | null {
    if (!this.text) {
      return null;
    }
    const segment = {
      text: this.text,
      confidence: this.count > 0 ? this.confidence / this.count : 0,
      start: this.start,
      duration: this.end > this.start ? this.end - this.start : 0,
      diarizationIndex: this.diarizationIndex,
    };
    this.reset();
    return segment;
  }

  private reset(): void {
    this.text = "";
    this.confidence = 0;
    this.count = 0;
    this.start = 0;
    this.end = 0;
    this.diarizationIndex = -1;
  }
}
