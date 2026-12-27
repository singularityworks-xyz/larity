import type { Commitment } from "../../commitment/types";
import type { Utterance } from "../../transcript/utterances/types";
import type { LiveRevisions } from "./revisions";

const historyChars = 4800;

export function recentEvidence(history: Utterance[]) {
  let start = history.length;
  let chars = 0;
  for (const utterance of history.slice(-48).reverse()) {
    if (
      start < history.length &&
      chars + utterance.text.length > historyChars
    ) {
      break;
    }
    start--;
    chars += utterance.text.length;
  }
  return history.slice(start);
}

export function activeCommitments(
  ledger: readonly Commitment[],
  turn: Utterance,
  revisions: LiveRevisions
) {
  return ledger.filter(
    (c) =>
      c.utteranceId !== turn.utteranceId &&
      c.status !== "superseded" &&
      c.status !== "contradicted" &&
      c.timestamp <= turn.timestamp &&
      revisions.activeText(c.utteranceId, c.statement) === c.statement
  );
}

// Prove the decision sees the entire active ledger. Never truncate one promise
// or treat an uncertain version as equivalent to the one in recent speech.
export function directCommitments(ledger: Commitment[], history: Utterance[]) {
  if (!ledger.length) {
    return [];
  }
  const visible = recentEvidence(history);
  const byId = new Map(visible.map((u) => [u.utteranceId, u]));
  let budget = Math.min(
    640,
    historyChars - visible.reduce((total, u) => total + u.text.length, 0)
  );
  const direct: Commitment[] = [];
  for (const item of ledger) {
    const prior = byId.get(item.utteranceId);
    if (prior) {
      if (
        prior.text !== item.statement ||
        prior.speaker.speakerId !== item.speaker.speakerId ||
        prior.speaker.userId !== item.speaker.userId
      ) {
        return;
      }
      continue;
    }
    budget -= item.statement.length;
    if (direct.length >= 3 || budget < 0) {
      return;
    }
    direct.push(item);
  }
  return direct;
}
