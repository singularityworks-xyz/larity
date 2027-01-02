import {
  conversation,
  transcriptOverview,
  turnAt,
} from "../../packages/contracts/src/transcript.ts";

export const meetingId = "00000000-0000-4000-8000-000000000001";
export const turnCount = 50_000;
export const finalTurn = "Final transcript sentinel";
const duration = turnCount * 2;
const revision = "00000000-0000-4000-8000-000000000002";
const data = conversation({
  content: JSON.stringify(
    Array.from({ length: turnCount }, (_, index) => ({
      speaker: index % 2 ? "Jamie" : "Alex",
      text: index === turnCount - 1 ? finalTurn : `Transcript turn ${index}`,
      timestamp: index * 2,
      duration: 1.5,
      channel: 0,
    }))
  ),
  duration,
});
const overview = transcriptOverview(data);

function page(params) {
  const after = Number(params.get("after") ?? -1);
  const limit = Number(params.get("limit") ?? 50);
  const speaker = params.get("speaker");
  const query = params.get("q")?.toLowerCase();
  const time = params.get("time");
  const target = time === null ? null : turnAt(data.turns, Number(time));
  const start = target ? target.index : after + 1;
  const skip = Number(params.get("skip") ?? 0);
  const matches =
    query || speaker
      ? data.turns.filter(
          (turn) =>
            (!speaker || turn.speaker === speaker) &&
            (!query ||
              `${turn.speaker} ${turn.text}`.toLowerCase().includes(query))
        )
      : data.turns;
  const remaining =
    matches === data.turns
      ? matches.slice(start + skip, start + skip + limit + 1)
      : matches
          .filter((turn) => turn.index >= start)
          .slice(skip, skip + limit + 1);
  const turns = remaining.slice(0, limit);
  return {
    focus: target?.index ?? null,
    next: remaining.length > limit ? turns.at(-1).index : null,
    overview: params.has("revision") ? undefined : overview,
    revision,
    total: params.get("count") === "omit" ? undefined : matches.length,
    turns,
  };
}

export function transcriptFixture(url) {
  const route = `/api/meetings/${meetingId}`;
  if (url.pathname === route) {
    return {
      id: meetingId,
      title: "Large transcript fixture",
      status: "ENDED",
      client: { name: "Smoke workspace" },
      createdAt: "2027-01-02T12:00:00.000Z",
    };
  }
  if (url.pathname === `${route}/transcript-review`) {
    return page(url.searchParams);
  }
  if (url.pathname === `${route}/processing-status`) {
    return {
      overall: "complete",
      steps: { transcribe: "done", summary: "done" },
    };
  }
  if (url.pathname === `${route}/insights`) {
    return {
      analysis: null,
      decisions: [],
      importantPoints: [],
      tasks: [],
      openQuestions: [],
    };
  }
  if (url.pathname === `${route}/brief-versions`) {
    return null;
  }
}
