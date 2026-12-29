import { joinSources, speechSource } from "./source";

const syntheticPeriod = /([,;:])\.$/u;

import { startsSpeakerStatement } from "@larity/contracts/speakers";
import { MERGE_GROUPING_MS } from "../../env";
import { unassignedRemote } from "./endpoint";
import type { Utterance } from "./types";

export class UtteranceMerger {
  private readonly gapThreshold: number;
  private pending: Utterance | null = null;

  constructor(gapThreshold: number = MERGE_GROUPING_MS) {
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
    return output;
  }

  hasPending(): boolean {
    return this.pending !== null;
  }

  peekPending(): Utterance | null {
    return this.pending;
  }

  private shouldMerge(prev: Utterance, next: Utterance): boolean {
    if (
      prev.sessionId !== next.sessionId ||
      prev.channel !== next.channel ||
      next.startOffset < prev.startOffset ||
      unassignedRemote(prev) ||
      unassignedRemote(next)
    ) {
      return false;
    }
    // Preserve the point where a name was asserted or disputed, even
    // if the host confirms the contact after these two turns arrived.
    if (
      prev.speaker.nameDisputed !== next.speaker.nameDisputed ||
      (next.channel === 1 && startsSpeakerStatement(next.text))
    ) {
      return false;
    }
    if (
      prev.speaker.userId &&
      next.speaker.userId &&
      prev.speaker.userId !== next.speaker.userId
    ) {
      return false;
    }
    if (prev.speaker.speakerId !== next.speaker.speakerId) {
      // Fallback: if speakerId differs because speaker identification
      // resolved between utterances (e.g. "spk_1" → "user123"), check
      // whether Deepgram assigned the same diarization index.
      const sharesDiarization =
        prev.speaker.diarizationIndices.length > 0 &&
        next.speaker.diarizationIndices.length > 0 &&
        prev.speaker.diarizationIndices.some((di) =>
          next.speaker.diarizationIndices.includes(di)
        );
      if (!sharesDiarization) {
        return false;
      }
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
