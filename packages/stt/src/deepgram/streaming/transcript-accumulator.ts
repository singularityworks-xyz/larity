interface Segment {
  confidence: number;
  confirmationEnd: number;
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
  private confirmationEnd = 0;
  private diarizationIndex = -1;

  matchesConfirmed(text: string, voice: number) {
    return (
      this.count > 0 && this.text === text && this.diarizationIndex === voice
    );
  }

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
    this.confirmationEnd = Math.max(
      this.confirmationEnd,
      segment.confirmationEnd
    );
    if (end > this.end) {
      this.end = end;
    }
    if (segment.diarizationIndex >= 0) {
      this.diarizationIndex = segment.diarizationIndex;
    }
    return this.text;
  }

  partialText(text: string, index: number): string {
    // An interim can belong to the next voice. Leave the previous final
    // buffered until a confirmed speaker boundary or endpoint arrives.
    if (this.changesSpeaker(index)) {
      return text;
    }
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
      confirmationEnd: this.confirmationEnd,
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
    this.confirmationEnd = 0;
    this.diarizationIndex = -1;
  }
}
