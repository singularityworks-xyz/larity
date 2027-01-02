export interface TranscriptUtterance {
  channel: number;
  duration: number;
  id?: string;
  speaker: string;
  text: string;
  timestamp: number;
  type?: "TEAM" | "EXTERNAL";
}

export interface MeetingTranscript {
  content: string;
  createdAt: string;
  duration: number | null;
  format: "RAW" | "NORMALIZED" | "STRUCTURED";
  id: string;
  meetingId: string;
  wordCount: number | null;
}

export const transcriptPageLimit = 500;

const whitespace = /\s+/;

export function timestamp(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return [minutes, Math.floor(seconds % 60)]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function readTurns(
  transcript?: Pick<MeetingTranscript, "content">
): TranscriptUtterance[] {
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

export function conversation(
  transcript?: Pick<MeetingTranscript, "content" | "duration">
) {
  const rows = readTurns(transcript).sort((a, b) => a.timestamp - b.timestamp);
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
  const duration = turns.reduce(
    (end, turn) =>
      Math.max(end, turn.timestamp + (turn.duration > 0 ? turn.duration : 0)),
    transcript?.duration ?? 0
  );
  return { turns, people, timed, duration };
}

type Turn = ReturnType<typeof conversation>["turns"][number];

export function turnAt(turns: Turn[], time: number) {
  let low = 0;
  let high = turns.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((turns[mid]?.timestamp ?? Number.POSITIVE_INFINITY) <= time) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  const next = turns[low];
  for (let i = low - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn && turn.timestamp + turn.duration > time) {
      return turn;
    }
  }
  const last = turns[low - 1];
  if (!(last && next)) {
    return last ?? next;
  }
  return time - (last.timestamp + (last.duration || 0)) <= next.timestamp - time
    ? last
    : next;
}

export function speechBins(turns: Turn[], duration: number, count: number) {
  const step = duration / count;
  const bins = Array.from({ length: count }, (_, index) => ({
    index,
    activity: 0,
    speaker: "",
  }));
  if (!step) {
    return [];
  }
  for (const turn of turns) {
    const end = turn.timestamp + Math.max(0, turn.duration || 0);
    const start = Math.min(count - 1, Math.floor(turn.timestamp / step));
    const stop = Math.min(count - 1, Math.floor(end / step));
    const words = turn.text.trim().split(whitespace).length;
    const rate = turn.duration > 0 ? words / turn.duration : 1;
    for (let i = start; i <= stop; i++) {
      const bin = bins[i];
      const overlap =
        Math.min(end, (i + 1) * step) - Math.max(turn.timestamp, i * step);
      const activity = turn.duration > 0 ? (rate * overlap) / step : 1;
      if (bin && activity > bin.activity) {
        bin.activity = activity;
        bin.speaker = turn.speaker;
      }
    }
  }
  return bins;
}

export type ReviewTurn = ReturnType<typeof conversation>["turns"][number];

export interface TranscriptOverview {
  bins: ReturnType<typeof speechBins>;
  duration: number;
  hasTiming?: boolean;
  people: ReturnType<typeof conversation>["people"];
  previews: Array<Pick<
    ReviewTurn,
    "index" | "speaker" | "text" | "timestamp"
  > | null>;
  timed: boolean;
  total: number;
}

export interface TranscriptReviewSlice {
  focus: number | null;
  next: number | null;
  overview?: TranscriptOverview;
  revision: string;
  total?: number;
  turns: ReviewTurn[];
}

export interface TranscriptReviewPage extends TranscriptReviewSlice {
  total: number;
}

export function transcriptOverview(
  data: ReturnType<typeof conversation>
): TranscriptOverview {
  const bins = speechBins(data.turns, data.duration, 160);
  return {
    bins,
    duration: data.duration,
    people: data.people,
    previews: bins.map(({ index }) => {
      const turn = turnAt(
        data.turns,
        ((index + 0.5) / bins.length) * data.duration
      );
      return turn
        ? {
            index: turn.index,
            speaker: turn.speaker,
            text: turn.text.slice(0, 240),
            timestamp: turn.timestamp,
          }
        : null;
    }),
    timed: data.timed,
    hasTiming: data.turns.some(
      (turn) => turn.timestamp > 0 || turn.duration > 0
    ),
    total: data.turns.length,
  };
}
