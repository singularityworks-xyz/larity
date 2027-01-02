import { Search, X } from "lucide-react";
import { useRef } from "react";
import { getInitials } from "../../../components/avatar";
import { type conversation, timestamp, wordLengths } from "./conversation";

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
  const visible = new Set(matches.map((turn) => turn.index));
  function jump(index: number) {
    const target = list.current?.querySelector<HTMLElement>(
      `[data-turn="${index}"]`
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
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
        <TurnChart data={data} jump={jump} visible={visible} />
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
              <span data-side={turn.type}>{getInitials(turn.speaker)}</span>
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
  visible,
  jump,
}: {
  data: Conversation;
  visible: Set<number>;
  jump: (index: number) => void;
}) {
  if (data.bars.length < 2) {
    return null;
  }
  const short = data.bars.length < 20;
  const metric = data.timed ? "Speaking time" : "Word count";
  return (
    <>
      <div className="review-chart-label">
        <strong>Conversation</strong>
        <small>
          {short ? "Word lengths" : metric} by turn
          {data.bars.length < data.turns.length ? " group" : ""}
        </small>
      </div>
      <div className="review-bars" data-short={short}>
        {data.bars.map(({ first, weight }, index) => {
          const end = data.bars[index + 1]?.first.index ?? data.turns.length;
          const target = data.turns
            .slice(first.index, end)
            .find((turn) => visible.has(turn.index));
          const turn = target ?? first;
          const label = `${timestamp(turn.timestamp)} · ${turn.speaker}`;
          return (
            <button
              aria-label={`Jump to ${label}`}
              disabled={!target}
              key={first.key}
              onClick={() => jump(turn.index)}
              title={label}
              type="button"
            >
              {short ? (
                wordLengths(turn.text).map((word) => (
                  <i
                    data-side={turn.type}
                    key={word.key}
                    style={{ height: `${word.height}%` }}
                  />
                ))
              ) : (
                <i
                  data-side={turn.type}
                  style={{ height: `${12 + (88 * weight) / data.peak}%` }}
                />
              )}
            </button>
          );
        })}
      </div>
    </>
  );
}
