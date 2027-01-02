import { Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getInitials } from "../../../components/avatar";
import {
  type conversation,
  speechBins,
  timestamp,
  turnAt,
} from "./conversation";

export type Conversation = ReturnType<typeof conversation>;

export function ConversationPanel({
  data,
  speaker,
  search,
  setSearch,
  clearSpeaker,
  loading,
  failed,
  retry,
}: {
  data: Conversation;
  speaker: string;
  search: string;
  setSearch: (text: string) => void;
  clearSpeaker: () => void;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const query = search.trim().toLocaleLowerCase();
  const matches = data.turns.filter(
    (turn) =>
      (!speaker || speaker === turn.speaker) &&
      `${turn.speaker} ${turn.text}`.toLocaleLowerCase().includes(query)
  );

  function jump(index: number) {
    if (!matches.some((turn) => turn.index === index)) {
      flushSync(() => {
        setSearch("");
        clearSpeaker();
      });
    }
    const target = list.current?.querySelector<HTMLElement>(
      `[data-turn="${index}"]`
    );
    target?.focus({ preventScroll: true });
    const viewport = list.current;
    if (target && viewport) {
      const offset =
        target.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top;
      viewport.scrollTop +=
        offset - Math.max(0, (viewport.clientHeight - target.clientHeight) / 2);
    }
  }
  if (loading) {
    return <p className="review-message">Loading transcript…</p>;
  }
  if (failed || !data.turns.length) {
    return (
      <div className="review-message">
        Transcript unavailable.{" "}
        {failed && (
          <button onClick={retry} type="button">
            Try again
          </button>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="review-tools">
        <div className="review-search" data-field-focus="">
          <Search size={16} />
          <input
            aria-label="Search transcript"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search in transcript"
            type="search"
            value={search}
          />
          {speaker && (
            <button onClick={clearSpeaker} type="button">
              {speaker}
              <X size={13} />
            </button>
          )}
          <small role="status">
            {matches.length} {matches.length === 1 ? "result" : "results"}
          </small>
        </div>
        <TurnChart data={data} jump={jump} />
      </div>
      <div className="review-lines" ref={list}>
        {matches.length === 0 && (
          <p className="review-message">
            No matching turns.{" "}
            <button
              onClick={() => {
                setSearch("");
                clearSpeaker();
              }}
              type="button"
            >
              Clear filters
            </button>
          </p>
        )}
        {matches.map((turn) => (
          <div
            className="review-turn"
            data-turn={turn.index}
            key={turn.key}
            tabIndex={-1}
          >
            <div className="review-person">
              <span
                data-color={
                  data.people.findIndex(
                    (person) => person.name === turn.speaker
                  ) % 4
                }
              >
                {getInitials(turn.speaker)}
              </span>
              <div>
                <strong>{turn.speaker}</strong>
                <small>{timestamp(turn.timestamp)}</small>
              </div>
            </div>
            <p>{turn.text}</p>
            {turn.text.trim().endsWith("?") && (
              <small className="review-question">Question</small>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function TurnChart({
  data,
  jump,
}: {
  data: Conversation;
  jump: (index: number) => void;
}) {
  const [hover, setHover] = useState<number>();
  const [selected, setSelected] = useState(0);
  const bins = useMemo(
    () => speechBins(data.turns, data.duration, 160),
    [data]
  );
  const peak = Math.max(1, ...bins.map((bin) => bin.activity));
  const position = hover ?? selected;
  const time = position * data.duration;
  const turn = turnAt(data.turns, time);
  if (
    !(
      turn &&
      data.duration &&
      data.turns.some((row) => row.timestamp > 0 || row.duration > 0)
    )
  ) {
    return null;
  }
  function seek(value: number) {
    const target = turnAt(data.turns, value * data.duration);
    if (target) {
      setSelected(value);
      jump(target.index);
    }
  }
  function fraction(event: React.MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
  }
  return (
    <div className="review-timeline">
      <div className="review-chart-label">
        <strong>Speech activity</strong>
        <span>
          {timestamp(time)} / {timestamp(data.duration)}
        </span>
      </div>
      <button
        aria-label="Explore transcript by time"
        className="review-bars"
        onBlur={() => setHover(undefined)}
        onClick={(event) => seek(event.detail ? fraction(event) : position)}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            const next =
              data.turns[turn.index + (event.key === "ArrowRight" ? 1 : -1)];
            if (next) {
              setHover(next.timestamp / data.duration);
            }
          }
        }}
        onMouseLeave={() => setHover(undefined)}
        onMouseMove={(event) => setHover(fraction(event))}
        type="button"
      >
        {bins.map((bin) => (
          <i
            data-color={
              data.people.findIndex((person) => person.name === bin.speaker) % 4
            }
            key={bin.index}
            style={{
              height: bin.activity
                ? `${12 + (88 * bin.activity) / peak}%`
                : "3px",
            }}
          />
        ))}
        <b style={{ left: `${position * 100}%` }} />
      </button>
      <div className="review-preview">
        <strong>{turn.speaker}</strong>
        <span>{turn.text}</span>
      </div>
    </div>
  );
}
