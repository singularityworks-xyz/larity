import {
  type TranscriptOverview,
  type TranscriptReviewPage,
  timestamp,
  turnAt,
} from "@larity/contracts/transcript";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getInitials } from "../../../components/avatar";

import { ApiError } from "../../../lib/api";
import { transcriptPage } from "./use-meeting-transcript";
import {
  useTranscriptResults,
  useTranscriptWindow,
} from "./use-transcript-window";

export function ConversationPanel({
  root,
  meetingId,
  speaker,
  search,
  setSearch,
  clearSpeaker,
  loading,
  failed,
  retry,
}: {
  root?: TranscriptReviewPage;
  meetingId: string;
  speaker: string;
  search: string;
  setSearch: (text: string) => void;
  clearSpeaker: () => void;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(search);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);
  const results = useTranscriptResults(meetingId, root, query, speaker);
  const first = results.first;
  const data = root?.overview;
  const colors = useMemo(
    () =>
      new Map(data?.people.map((person, index) => [person.name, index % 4])),
    [data?.people]
  );
  const pendingFocus = useRef<number | null>(null);
  const jumpRequest = useRef<AbortController | null>(null);
  const [seekFailure, setSeekFailure] = useState(false);
  const virtual = useVirtualizer({
    count: first?.total ?? 0,
    getScrollElement: () => list.current,
    estimateSize: () => 92,
    overscan: 6,
    useAnimationFrameWithResizeObserver: true,
  });
  const visible = virtual.getVirtualItems();
  const [lastVisible] = visible.slice(-1);
  const pages = useTranscriptWindow({
    meetingId,
    first,
    q: query,
    speaker,
    from: visible[0]?.index ?? 0,
    to: lastVisible?.index ?? -1,
  });
  const failure = pages.error ?? results.failed;
  const changed = failure instanceof ApiError && failure.status === 409;
  const refreshedRevision = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (changed && refreshedRevision.current !== root?.revision) {
      refreshedRevision.current = root?.revision;
      retry();
    }
  }, [changed, root?.revision, retry]);

  useEffect(() => () => jumpRequest.current?.abort(), []);
  const scrollKey = `${root?.revision ?? ""}\u001f${query}\u001f${speaker}`;
  const previousScrollKey = useRef(scrollKey);
  const unfilteredAnchor = useRef({ revision: root?.revision, index: 0 });
  const filtered = Boolean(query || speaker);
  useLayoutEffect(() => {
    if (previousScrollKey.current === scrollKey) {
      return;
    }
    previousScrollKey.current = scrollKey;
    virtual.measure();
    const anchor = unfilteredAnchor.current;
    const restore = !filtered && anchor.revision === root?.revision;
    if (restore && anchor.index > 0) {
      virtual.scrollToIndex(anchor.index, { align: "start" });
    } else if (list.current) {
      list.current.scrollTop = 0;
    }
  }, [scrollKey, virtual, filtered, root?.revision]);

  async function jump(time: number) {
    if (!root) {
      return;
    }
    jumpRequest.current?.abort();
    const controller = new AbortController();
    jumpRequest.current = controller;
    setSeekFailure(false);
    try {
      const page = await transcriptPage(
        meetingId,
        { revision: root.revision, time, limit: 1 },
        controller.signal
      );
      if (controller.signal.aborted || page.focus === null) {
        return;
      }
      const index = page.focus;
      flushSync(() => {
        setSearch("");
        setQuery("");
        clearSpeaker();
      });
      pendingFocus.current = index;
      virtual.scrollToIndex(index, { align: "center" });
      const target = list.current?.querySelector<HTMLElement>(
        `[data-turn="${index}"]`
      );
      if (target) {
        target.focus({ preventScroll: true });
        pendingFocus.current = null;
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof ApiError && error.status === 409) {
          retry();
        } else {
          setSeekFailure(true);
        }
      }
    }
  }
  if (loading) {
    return <p className="review-message">Loading transcript…</p>;
  }
  if (failed || !data || !root?.total) {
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
            {first
              ? `${first.total} ${first.total === 1 ? "result" : "results"}`
              : "Searching…"}
          </small>
        </div>
        <TurnChart
          complete={root.turns.length === root.total ? root.turns : undefined}
          data={data}
          jump={jump}
        />
        {seekFailure && (
          <p role="status">
            Couldn’t jump to this moment. Try selecting it again.
          </p>
        )}
      </div>
      <div
        className="review-lines"
        onScroll={(event) => {
          if (!filtered) {
            const row = virtual.getVirtualItemForOffset(
              event.currentTarget.scrollTop
            );
            if (row) {
              unfilteredAnchor.current = {
                revision: root?.revision,
                index: row.index,
              };
            }
          }
        }}
        ref={list}
      >
        {failure && !changed && (
          <p className="review-message">
            Couldn’t load transcript results.{" "}
            <button
              onClick={() => {
                pages.retry();
                results.retry();
              }}
              type="button"
            >
              Try again
            </button>
          </p>
        )}
        {first?.total === 0 && (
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
        <div style={{ position: "relative", height: virtual.getTotalSize() }}>
          {visible.map((row) => {
            const turn = pages.at(row.index);
            if (!turn) {
              return (
                <div
                  aria-hidden
                  className="review-turn review-turn-placeholder"
                  key={row.key}
                  style={{
                    position: "absolute",
                    insetInline: 0,
                    top: 0,
                    height: row.size,
                    transform: `translateY(${row.start}px)`,
                  }}
                >
                  <span />
                  <span />
                </div>
              );
            }
            return (
              <div
                className="review-turn"
                data-index={row.index}
                data-turn={turn.index}
                key={row.key}
                ref={(element) => {
                  virtual.measureElement(element);
                  if (element && pendingFocus.current === turn.index) {
                    pendingFocus.current = null;
                    element.focus({ preventScroll: true });
                  }
                }}
                style={{
                  position: "absolute",
                  insetInline: 0,
                  top: 0,
                  transform: `translateY(${row.start}px)`,
                }}
                tabIndex={-1}
              >
                <div className="review-person">
                  <span data-color={colors.get(turn.speaker)}>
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
            );
          })}
        </div>
      </div>
    </>
  );
}

function TurnChart({
  complete,
  data,
  jump,
}: {
  complete?: TranscriptReviewPage["turns"];
  data: TranscriptOverview;
  jump: (time: number) => void;
}) {
  const [hover, setHover] = useState<number>();
  const [selected, setSelected] = useState(0);
  const { bins, previews } = data;
  const bars = useMemo(() => {
    const peak = Math.max(1, ...bins.map((bin) => bin.activity));
    const colors = new Map(
      data.people.map((person, index) => [person.name, index % 4])
    );
    return bins.map((bin) => (
      <i
        data-color={colors.get(bin.speaker)}
        key={bin.index}
        style={{
          height: bin.activity ? `${12 + (88 * bin.activity) / peak}%` : "3px",
        }}
      />
    ));
  }, [bins, data.people]);
  const position = hover ?? selected;
  const time = position * data.duration;
  const index = Math.min(
    previews.length - 1,
    Math.floor(position * previews.length)
  );
  const turn = complete ? turnAt(complete, time) : previews[index];
  if (!(turn && data.duration)) {
    return null;
  }
  function seek(value: number) {
    setSelected(value);
    jump(value * data.duration);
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
            if (complete) {
              const adjacent =
                complete[turn.index + (event.key === "ArrowRight" ? 1 : -1)];
              if (adjacent) {
                setHover(adjacent.timestamp / data.duration);
              }
              return;
            }
            const next = Math.max(
              0,
              Math.min(
                previews.length - 1,
                index + (event.key === "ArrowRight" ? 1 : -1)
              )
            );
            setHover((next + 0.5) / previews.length);
          }
        }}
        onMouseLeave={() => setHover(undefined)}
        onMouseMove={(event) => setHover(fraction(event))}
        type="button"
      >
        {bars}
        <b style={{ left: `${position * 100}%` }} />
      </button>
      <div className="review-preview">
        <strong>{turn.speaker}</strong>
        <span>{turn.text}</span>
      </div>
    </div>
  );
}
