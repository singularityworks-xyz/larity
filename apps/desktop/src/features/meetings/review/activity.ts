import type { TranscriptUtterance } from "./types";
export function readTurns(content?: string): TranscriptUtterance[] {
  if (!content) {
    return [];
  }
  try {
    const rows: unknown = JSON.parse(content);
    return Array.isArray(rows)
      ? rows.filter(
          (t) =>
            t &&
            typeof t.text === "string" &&
            Number.isFinite(t.timestamp) &&
            t.timestamp >= 0
        )
      : [];
  } catch {
    return [];
  }
}

const columns = 96;
export function speechActivity(turns: TranscriptUtterance[], seconds: number) {
  const spans = turns.filter(
    (t) =>
      (t.type === "TEAM" || t.type === "EXTERNAL") &&
      Number.isFinite(t.duration) &&
      t.duration > 0
  );
  const duration = spans.reduce(
    (end, t) => Math.max(end, t.timestamp + t.duration),
    seconds || 0
  );
  if (!(spans.length && Number.isFinite(duration))) {
    return;
  }
  const step = duration / columns;
  const values = Array.from({ length: columns }, (_, i) => ({
    at: i * step,
    team: 0,
    external: 0,
  }));
  for (const t of spans) {
    const end = t.timestamp + t.duration;
    for (
      let i = Math.floor(t.timestamp / step);
      i < columns && i * step < end;
      i++
    ) {
      const bucket = values[i];
      if (!bucket) {
        continue;
      }
      const track = t.type === "EXTERNAL" ? "external" : "team";
      const overlap =
        Math.min(end, bucket.at + step) - Math.max(t.timestamp, bucket.at);
      bucket[track] = Math.min(1, bucket[track] + overlap / step);
    }
  }
  return { values, duration };
}
