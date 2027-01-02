import { joinSources, speechSource } from "./source";

const syntheticPeriod = /([,;:])\.$/u;

import { startsSpeakerStatement } from "@larity/contracts/speakers";
import { MERGE_GROUPING_MS } from "../../env";
import {
  adjacentContinuation,
  continuationText,
  continuousVoice,
  materiallyQualifies,
} from "./endpoint";
import type { Utterance } from "./types";

export class UtteranceMerger {
  private readonly gapThreshold: number;
  private pending: Utterance | null = null;

  // Resuming speech can justify a wait without establishing a continuation.
  correctionOnly = false;
  readonly commercial: boolean;
  constructor(gapThreshold: number = MERGE_GROUPING_MS, commercial = false) {
    this.commercial = commercial;
    this.gapThreshold = gapThreshold;
  }

  push(utterance: Utterance): Utterance | null {
    if (this.pending === null) {
      this.pending = utterance;
      return null;
    }

    const shouldMerge = this.shouldMerge(this.pending, utterance);

    if (shouldMerge) {
      this.pending = this.merge(this.pending, utterance);
      return null;
    }
    const output = this.pending;
    this.pending = utterance;
    return output;
  }

  flush(): Utterance | null {
    const output = this.pending;
    this.pending = null;
    this.correctionOnly = false;
    return output;
  }

  hasPending(): boolean {
    return this.pending !== null;
  }

  peekPending(): Utterance | null {
    return this.pending;
  }

  qualifyPublished(prior: Utterance, next: Utterance) {
    if (
      !this.commercial ||
      this.pending ||
      !prior.revision ||
      !(prior.speaker.confidence > 0) ||
      !materiallyQualifies(prior.text, next.text) ||
      !this.shouldMerge(prior, next)
    ) {
      return;
    }
    return { ...this.merge(prior, next), revision: prior.revision };
  }

  private shouldMerge(prev: Utterance, next: Utterance): boolean {
    if (
      prev.sessionId !== next.sessionId ||
      next.timestamp < prev.timestamp ||
      next.startOffset < prev.startOffset ||
      !continuousVoice(prev, next)
    ) {
      return false;
    }
    // A partial may have kept the previous turn open. Recheck the
    // provider's final timing before attaching a repair or exception.
    if (this.commercial) {
      const continuation = continuationText(prev, next.text, true);
      if (
        continuation
          ? !adjacentContinuation(prev, next.timestamp, next.startOffset)
          : this.correctionOnly
      ) {
        return false;
      }
    }
    // Preserve the point where a name was asserted or disputed, even
    // if the host confirms the contact after these two turns arrived.
    if (next.channel === 1 && startsSpeakerStatement(next.text)) {
      return false;
    }

    const prevEndTime = prev.timestamp + prev.duration * 1000;
    const gap = next.timestamp - prevEndTime;

    if (gap > this.gapThreshold) {
      return false;
    }

    return true;
  }

  private merge(prev: Utterance, next: Utterance): Utterance {
    const combinedText = `${prev.text.trimEnd().replace(syntheticPeriod, "$1")} ${next.text}`;

    const totalWords = prev.wordCount + next.wordCount;
    const weightedConfidence =
      totalWords > 0
        ? (prev.confidenceScore * prev.wordCount +
            next.confidenceScore * next.wordCount) /
          totalWords
        : (prev.confidenceScore + next.confidenceScore) / 2;

    const combinedDuration = Math.max(
      prev.duration,
      next.startOffset - prev.startOffset + next.duration
    );

    return {
      [speechSource]: joinSources(prev, next, combinedText),
      channel: prev.channel,
      utteranceId: prev.utteranceId,
      sessionId: prev.sessionId,
      speaker:
        prev.channel === 1 && prev.speaker.userId
          ? {
              ...prev.speaker,
              diarizationIndices: [
                ...new Set([
                  ...prev.speaker.diarizationIndices,
                  ...next.speaker.diarizationIndices,
                ]),
              ],
            }
          : prev.speaker,
      text: combinedText,
      timestamp: prev.timestamp,
      confidenceScore: Math.round(weightedConfidence * 100) / 100,
      startOffset: prev.startOffset,
      duration: combinedDuration,
      wordCount: totalWords,
      mergedCount: prev.mergedCount + next.mergedCount,
      topicId: prev.topicId,
    };
  }
}
