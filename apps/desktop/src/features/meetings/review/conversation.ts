import type { MeetingTranscript, TranscriptUtterance } from "./types";

const whitespace = /\s+/;

export function timestamp(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return [minutes, Math.floor(seconds % 60)]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function readTurns(transcript?: MeetingTranscript): TranscriptUtterance[] {
  if (!transcript?.content.trim()) {
    return [];
  }
  try {
    const parsed = JSON.parse(transcript.content);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((turn) => typeof turn?.text === "string")
        .map((turn) => ({
          ...turn,
          speaker:
            typeof turn.speaker === "string" && turn.speaker.trim()
              ? turn.speaker
              : "Unknown",
          timestamp: Number.isFinite(turn.timestamp)
            ? Math.max(0, turn.timestamp)
            : 0,
        }));
    }
  } catch {
    // Plain text transcripts have no speaker or timing information.
  }
  return [
    {
      speaker: "Transcript",
      text: transcript.content,
      timestamp: 0,
      duration: 0,
      channel: 0,
    },
  ];
}

export function conversation(transcript?: MeetingTranscript) {
  const rows = readTurns(transcript);
  const timed = rows.every(
    (row) => Number.isFinite(row.duration) && row.duration > 0
  );
  const speakers = new Map<string, number>();
  const sides = new Map<string, TranscriptUtterance["type"]>();
  const turns = rows.map((row, index) => {
    const weight = timed
      ? row.duration
      : row.text.trim().split(whitespace).filter(Boolean).length;
    sides.set(row.speaker, row.type);
    speakers.set(row.speaker, (speakers.get(row.speaker) ?? 0) + weight);
    return {
      ...row,
      index,
      weight,
      key: row.id ?? `${index}-${row.timestamp}`,
    };
  });
  const total = [...speakers.values()].reduce((sum, num) => sum + num, 0);
  const people = [...speakers].map(([name, value]) => ({
    name,
    side: sides.get(name),
    share: Math.round((100 * value) / (total || 1)),
  }));
  const bars: { first: (typeof turns)[number]; weight: number }[] = [];
  const stride = Math.max(1, Math.ceil(turns.length / 100));
  for (let i = 0; i < turns.length; i += stride) {
    const group = turns.slice(i, i + stride);
    const first = group[0];
    if (first) {
      bars.push({ first, weight: group.reduce((sum, t) => sum + t.weight, 0) });
    }
  }
  return {
    turns,
    people,
    timed,
    bars,
    peak: Math.max(1, ...bars.map((bar) => bar.weight)),
  };
}

export function wordLengths(text: string) {
  return text
    .trim()
    .split(whitespace)
    .slice(0, 60)
    .map((word, index) => ({
      key: `${index}-${word}`,
      height: Math.min(100, 12 + word.length * 8),
    }));
}
