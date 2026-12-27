import type { ClaimRevision } from "meeting-mode";

interface Segment {
  channel: number;
  duration: number;
  speaker: string;
  text: string;
  timestamp: number;
}
interface Token<T extends Segment> {
  end: number;
  start: number;
  turn: T;
  word: string;
}
const word = /[\p{L}\p{N}\p{M}]+|[%$₹£€]/gu;
const punctuation = /^[.,;:?!।]+/u;

function read<T extends Segment>(turn: T): Token<T>[] {
  return [...turn.text.matchAll(word)].map((m) => ({
    turn,
    word: m[0] === "%" ? "percent" : m[0].toLowerCase(),
    start: m.index,
    end: m.index + m[0].length,
  }));
}

// Live and post-meeting STT split sentences differently. Only project a unique
// verbatim match inside the original channel and time window. Never edit audio
// or the persisted transcript, or use a global text replacement.
function match<T extends Segment>(turns: T[], edit: ClaimRevision) {
  const target = read({
    text: edit.original,
    speaker: "",
    timestamp: 0,
    duration: 0,
    channel: edit.channel,
  });
  if (!target.length) {
    return;
  }
  const tokens = turns
    .filter(
      (t) =>
        t.channel === edit.channel &&
        t.timestamp <= edit.startOffset + edit.duration + 1 &&
        t.timestamp + t.duration >= edit.startOffset - 1
    )
    .flatMap(read);
  let found: Token<T>[] | undefined;
  for (let i = 0; i <= tokens.length - target.length; i++) {
    const first = tokens[i];
    if (!first || first.word !== target[0]?.word) {
      continue;
    }
    const span = tokens.slice(i, i + target.length);
    if (
      span.every(
        (token, j) =>
          token.word === target[j]?.word &&
          token.turn.speaker === first.turn.speaker
      )
    ) {
      if (found) {
        return;
      }
      found = span;
    }
  }
  return found;
}

function project<T extends Segment>(span: Token<T>[], remaining: string) {
  const first = span[0];
  const last = span.at(-1);
  if (!(first && last)) {
    return;
  }
  const prefix = first.turn.text.slice(0, first.start).trimEnd();
  const suffix = last.turn.text
    .slice(last.end)
    .replace(punctuation, "")
    .trimStart();
  for (const { turn } of span) {
    turn.text = "";
  }
  first.turn.text = [prefix, remaining].filter(Boolean).join(" ");
  last.turn.text = [last.turn.text, suffix].filter(Boolean).join(" ");
}

export function applyClaimRevisions<T extends Segment>(
  raw: T[],
  edits: ClaimRevision[]
) {
  const turns = raw.map((turn) => ({ ...turn }));
  const unmatched: ClaimRevision[] = [];
  for (const edit of edits) {
    const span = match(turns, edit);
    if (span) {
      project(span, edit.remaining);
    } else {
      unmatched.push(edit);
    }
  }
  return { utterances: turns.filter((turn) => turn.text.trim()), unmatched };
}
