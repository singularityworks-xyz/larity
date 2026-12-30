import type { SpeechEvidence, SttResult } from "@larity/stt";
import type { Utterance } from "./types";
export const speechSource = Symbol("speechSource");
export interface SourceFragment {
  readonly channel: number;
  readonly diarizationIndex: number;
  readonly duration: number;
  readonly evidence?: SpeechEvidence;
  readonly offset: number;
  readonly start: number;
  readonly text: string;
}
export interface TurnSource {
  readonly complete: boolean;
  readonly fragments: readonly SourceFragment[];
  readonly revision: number;
  readonly sessionId: string;
  readonly text: string;
  readonly utteranceId: string;
}

// Symbol metadata follows in-process object copies but is absent from JSON,
// including persistence, transcript broadcasts and provider prompts.
export function attachSource(
  turn: Utterance,
  result: SttResult,
  supplied?: SpeechEvidence
) {
  let evidence = supplied;
  // Keep the mutable silence timer out of the evidence snapshot.
  if (evidence?.silence) {
    const { silence: _silence, ...source } = evidence;
    evidence = source.parts.length ? source : undefined;
  }
  if (!evidence) {
    if (turn[speechSource]) {
      turn[speechSource] = undefined;
    }
    return;
  }
  const { sessionId, utteranceId, text } = turn;
  const { channel, diarizationIndex, start, duration } = result;
  const matches =
    evidence.parts.map((p) => p.text).join(" ") === result.transcript;
  turn[speechSource] = {
    sessionId,
    utteranceId,
    text,
    revision: turn.revision ?? 0,
    complete: !!(matches && evidence.complete),
    fragments: [
      {
        channel,
        diarizationIndex,
        start,
        duration,
        offset: 0,
        text,
        evidence: matches ? evidence : undefined,
      },
    ],
  };
}

const syntheticPeriod = /([,;:])\.$/u;
export function joinSources(
  prev: Utterance,
  next: Utterance,
  text: string
): TurnSource | undefined {
  const first = sourceFor(prev);
  const second = sourceFor(next);
  if (
    !(first && second) ||
    first.sessionId !== second.sessionId ||
    !text.endsWith(second.text) ||
    !text.startsWith(first.text.replace(syntheticPeriod, "$1"))
  ) {
    return;
  }
  const offset = text.length - next.text.length;
  const fragments = [
    ...first.fragments,
    ...second.fragments.map((part) => ({
      ...part,
      offset: part.offset + offset,
    })),
  ];
  const complete = first.complete && second.complete && fragments.length <= 16;
  return { ...first, text, complete, fragments: fragments.slice(0, 16) };
}

export function sourceFor(turn: Utterance) {
  const source = turn[speechSource];
  if (
    source &&
    source.sessionId === turn.sessionId &&
    source.utteranceId === turn.utteranceId &&
    source.revision === (turn.revision ?? 0) &&
    source.text === turn.text &&
    (turn.channel === undefined ||
      source.fragments.every((part) => part.channel === turn.channel))
  ) {
    return source;
  }
}
