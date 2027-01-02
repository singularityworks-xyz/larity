import { useMemo } from "react";
import { readTurns, speechActivity } from "./activity";
import { formatTime } from "./meeting-brief";
import { useMeetingTranscript } from "./use-meeting-transcript";

export function SpeechActivity({ meetingId }: { meetingId: string }) {
  const { data } = useMeetingTranscript(meetingId);
  const chart = useMemo(
    () => speechActivity(readTurns(data?.content), data?.duration ?? 0),
    [data]
  );
  if (!chart) {
    return null;
  }
  return (
    <figure className="rounded-2xl border border-black/10 bg-white px-5 py-4 text-stone-900">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 font-semibold text-sm">
        Speech activity
        <span className="flex gap-4 font-normal text-stone-600 text-xs">
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-teal-700" />
            Team
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-orange-500" />
            External
          </span>
        </span>
      </figcaption>
      <svg
        aria-label="Share of each interval with transcribed speech, team above and external below"
        className="my-2 h-16 w-full"
        preserveAspectRatio="none"
        role="img"
        viewBox="0 0 768 68"
      >
        <title>Speech activity by time</title>
        {chart.values.map(({ at, team, external }, i) => (
          <g key={at} transform={`translate(${i * 8 + 2} 34)`}>
            <title>
              {formatTime(at)} · Team {Math.round(team * 100)}% · External{" "}
              {Math.round(external * 100)}%
            </title>
            <rect fill="#d6d3d1" height="2" rx="1" width="3" x="0" y="-1" />
            {team > 0 && (
              <rect
                fill="#0f766e"
                height={30 * team}
                rx="1.5"
                width="3"
                x="0"
                y={-3 - 30 * team}
              />
            )}
            {external > 0 && (
              <rect
                fill="#f97316"
                height={30 * external}
                rx="1.5"
                width="3"
                x="0"
                y="3"
              />
            )}
          </g>
        ))}
      </svg>
      <div className="flex justify-between font-mono text-[11px] text-stone-500">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <span key={f}>{formatTime(chart.duration * f)}</span>
        ))}
      </div>
    </figure>
  );
}
