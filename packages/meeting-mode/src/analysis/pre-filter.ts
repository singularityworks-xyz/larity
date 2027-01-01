import type { Utterance } from "../transcript/utterances/types";
import { normalizeForComparison } from "./text-utils";

const EVIDENCE_PUNCTUATION = /[^\p{L}\p{N}\p{M}\s$€£₹%.?+:,/−-]/gu;
const TRAILING_FULL_STOP = /\.$/;

function normalizeEvidence(text: string): string {
  return normalizeForComparison(text)
    .replace(EVIDENCE_PUNCTUATION, "")
    .replace(TRAILING_FULL_STOP, "")
    .trim();
}

const RECENT_WINDOW_SIZE = 12;
const ACKNOWLEDGEMENT_PHRASES = new Set([
  "ok",
  "okay",
  "yeah",
  "yep",
  "yup",
  "right",
  "sure",
  "haan",
  "ha",
  "hmm",
  "hmmm",
  "theek hai",
  "thik hai",
  "thik he",
  "mmhmm",
  "mm hmm",
]);

export interface PreFilterDecision {
  dropped: boolean;
  reason?: "too_short" | "acknowledgement" | "near_duplicate";
}

export class PreFilter {
  private readonly sessions = new Map<
    string,
    { owner: string; text: string; from: number; to: number; id: string }[]
  >();

  evaluate(utterance: Utterance): PreFilterDecision {
    const normalized = normalizeEvidence(utterance.text);
    if (!normalized) {
      return { dropped: true, reason: "too_short" };
    }

    if (ACKNOWLEDGEMENT_PHRASES.has(normalized)) {
      return { dropped: true, reason: "acknowledgement" };
    }

    const { speaker } = utterance;
    const owner = JSON.stringify([
      utterance.channel,
      speaker.type,
      speaker.userId ?? null,
      speaker.speakerId,
    ]);
    const recent = this.sessions.get(utterance.sessionId) ?? [];
    const from = utterance.startOffset;
    const to = from + utterance.duration;
    if (
      recent.some(
        (row) =>
          row.id === utterance.utteranceId ||
          (row.owner === owner &&
            row.text === normalized &&
            from < row.to &&
            row.from < to)
      )
    ) {
      return { dropped: true, reason: "near_duplicate" };
    }
    recent.push({
      owner,
      text: normalized,
      from,
      to,
      id: utterance.utteranceId,
    });
    if (recent.length > RECENT_WINDOW_SIZE) {
      recent.shift();
    }
    this.sessions.set(utterance.sessionId, recent);
    return { dropped: false };
  }

  closeSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  closeAll(): void {
    this.sessions.clear();
  }
}
