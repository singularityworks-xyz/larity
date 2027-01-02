import {
  type ReviewTurn,
  type TranscriptOverview,
  type TranscriptReviewPage,
  timestamp,
  turnAt,
} from "@larity/contracts/transcript";
import { useQuery } from "@tanstack/react-query";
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

type TimelineTarget =
  | { index: number }
  | { time: number }
  | { turn: ReviewTurn };

async function resolveTimelineTarget(
  meetingId: string,
  revision: string,
  target: TimelineTarget,
  signal: AbortSignal
) {
  if ("turn" in target) {
    return target.turn;
  }
  const point = "index" in target ? { after: target.index - 1 } : target;
  const result = await transcriptPage(
    meetingId,
    { revision, limit: 1, ...point },
    signal
  );
  return result.turns[0];
}

function nextLayout() {
  return new Promise<void>((resolve) => {
    if (document.hidden) {
      setTimeout(resolve, 0);
    } else {
      requestAnimationFrame(() => resolve());
    }
  });
}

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
  const timelineJump = useRef(false);
  const jumpRequest = useRef<AbortController | null>(null);
  const [seekFailure, setSeekFailure] = useState(false);
  const virtual = useVirtualizer({
    count: first?.total ?? 0,
    enabled: Boolean(first),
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
  // A new result set gets a fresh viewport so prior scroll corrections cannot shrink it.
  const scrollKey = `${root?.revision ?? ""}\u001f${query}\u001f${speaker}`;
  const previousScrollKey = useRef(scrollKey);
  const unfilteredAnchor = useRef({ revision: root?.revision, index: 0 });
  const filtered = Boolean(query || speaker);
  useLayoutEffect(() => {
    if (previousScrollKey.current === scrollKey) {
      return;
    }
    previousScrollKey.current = scrollKey;
    virtual.cancelScroll();
    virtual.measure();
    if (timelineJump.current) {
      return;
    }
    const anchor = unfilteredAnchor.current;
    const restore = !filtered && anchor.revision === root?.revision;
    if (restore && anchor.index > 0) {
      virtual.scrollToIndex(anchor.index, { align: "start" });
    } else if (list.current) {
      // A filter reset is one synchronous write. An outstanding virtualizer
      // scroll could otherwise override the first scroll into the new results.
      list.current.scrollTop = 0;
      list.current.dispatchEvent(new Event("scroll"));
    }
  }, [scrollKey, virtual, filtered, root?.revision]);

  function turnOffset(index: number, viewportHeight: number) {
    let start = 0;
    let end = virtual.getTotalSize();
    // Read logical row positions without clamping them to the old scroll range.
    while (start <= end) {
      const offset = Math.floor((start + end) / 2);
      const row = virtual.getVirtualItemForOffset(offset);
      if (!row) {
        return;
      }
      if (row.index === index) {
        return row.start + (row.size - viewportHeight) / 2;
      }
      if (row.index < index) {
        start = offset + 1;
      } else {
        end = offset - 1;
      }
    }
  }

  async function scrollToTurn(index: number, signal: AbortSignal) {
    const viewport = list.current;
    if (!viewport) {
      return;
    }
    const offset = turnOffset(index, viewport.clientHeight);
    if (offset === undefined) {
      return;
    }
    virtual.cancelScroll();
    const destination = Math.max(
      0,
      Math.min(offset, virtual.getTotalSize() - viewport.clientHeight)
    );
    viewport.scrollTop = destination;
    if (Math.abs(viewport.scrollTop - destination) > 2) {
      await nextLayout();
      if (signal.aborted || list.current !== viewport) {
        return;
      }
      viewport.scrollTop = destination;
    }
    // Let the virtualizer read the new position before loading more rows.
    viewport.dispatchEvent(new Event("scroll"));
    const row = viewport.querySelector<HTMLElement>(`[data-turn="${index}"]`);
    if (row) {
      row.focus({ preventScroll: true });
      pendingFocus.current = null;
    }
  }

  async function showTurn(index: number, signal: AbortSignal) {
    timelineJump.current = true;
    try {
      flushSync(() => {
        setSearch("");
        setQuery("");
        clearSpeaker();
      });
    } finally {
      timelineJump.current = false;
    }
    // The filtered list may have been shorter than the viewport. Wait for the
    // unfiltered list's scroll range before writing the destination.
    if (filtered) {
      await nextLayout();
    }
    if (signal.aborted) {
      return;
    }
    pendingFocus.current = index;
    await scrollToTurn(index, signal);
  }

  async function jump(target: TimelineTarget) {
    if (!root) {
      return;
    }
    jumpRequest.current?.abort();
    const controller = new AbortController();
    jumpRequest.current = controller;
    setSeekFailure(false);
    try {
      const turn = await resolveTimelineTarget(
        meetingId,
        root.revision,
        target,
        controller.signal
      );
      if (controller.signal.aborted || !turn) {
        return;
      }
      await showTurn(turn.index, controller.signal);
      return controller.signal.aborted ? undefined : turn;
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
            onChange={(event) => {
              jumpRequest.current?.abort();
              pendingFocus.current = null;
              setSearch(event.target.value);
            }}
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
          data={data}
          initial={root.turns}
          jump={jump}
          key={root.revision}
          meetingId={meetingId}
          revision={root.revision}
        />
        {seekFailure && (
          <p role="status">
            Couldn’t jump to this moment. Try selecting it again.
          </p>
        )}
      </div>
      <div
        className="review-lines"
        key={scrollKey}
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

function useTimelinePreview(
  meetingId: string,
  revision: string,
  time: number | undefined,
  index: number | undefined
) {
  const [settled, setSettled] = useState<number>();
  useEffect(() => {
    if (time === undefined) {
      setSettled(undefined);
      return;
    }
    const timer = window.setTimeout(() => setSettled(time), 140);
    return () => window.clearTimeout(timer);
  }, [time]);
  const point = index ?? settled;
  const sameTime = time !== undefined && settled === time;
  const result = useQuery({
    queryKey: [
      "transcript-preview",
      meetingId,
      revision,
      index === undefined ? "time" : "index",
      point,
    ],
    queryFn: ({ signal }) =>
      transcriptPage(
        meetingId,
        {
          revision,
          limit: 1,
          ...(index === undefined ? { time: settled } : { after: index - 1 }),
        },
        signal
      ),
    enabled: index !== undefined || sameTime,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 10_000,
    retry: false,
  });
  return index !== undefined || sameTime ? result.data?.turns[0] : undefined;
}

function timelineTarget(
  time: number,
  index: number | undefined,
  exact: ReviewTurn | undefined,
  preview: ReviewTurn | undefined
): TimelineTarget {
  if (exact) {
    return { turn: exact };
  }
  if (index === undefined) {
    return { time };
  }
  if (preview?.index === index) {
    return { turn: preview };
  }
  return { index };
}

function TurnChart({
  initial,
  data,
  jump,
  meetingId,
  revision,
}: {
  initial: ReviewTurn[];
  data: TranscriptOverview;
  jump: (target: TimelineTarget) => Promise<ReviewTurn | undefined>;
  meetingId: string;
  revision: string;
}) {
  const [hover, setHover] = useState<number>();
  const [selected, setSelected] = useState(0);
  const [selection, setSelection] = useState<ReviewTurn>();
  const [keyboardIndex, setKeyboardIndex] = useState<number>();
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
  const pointerPosition = hover ?? selected;
  const pointerTime = pointerPosition * data.duration;
  const complete = initial.length === data.total;
  const [lastLoaded] = initial.slice(-1);
  const local =
    complete || pointerTime < (lastLoaded?.timestamp ?? 0)
      ? turnAt(initial, pointerTime)
      : undefined;
  const preview = useTimelinePreview(
    meetingId,
    revision,
    local || hover === undefined || keyboardIndex !== undefined
      ? undefined
      : pointerTime,
    complete ? undefined : keyboardIndex
  );
  const index = Math.min(
    previews.length - 1,
    Math.floor(pointerPosition * previews.length)
  );
  const fallback = local ?? previews[index];
  const turn =
    preview ??
    (hover === undefined && keyboardIndex === undefined
      ? selection
      : undefined) ??
    fallback;
  const position =
    keyboardIndex !== undefined && preview
      ? preview.timestamp / data.duration
      : pointerPosition;
  const time = position * data.duration;
  const hasTimeline =
    data.hasTiming ??
    (!complete || initial.some((row) => row.timestamp > 0 || row.duration > 0));
  if (!(turn && data.duration && hasTimeline)) {
    return null;
  }
  function clearPreview() {
    setHover(undefined);
    setKeyboardIndex(undefined);
  }
  function seek(value: number, keyboard: boolean) {
    setSelected(value);
    const time = value * data.duration;
    const exact =
      complete || time < (lastLoaded?.timestamp ?? 0)
        ? turnAt(initial, time)
        : undefined;
    const target = timelineTarget(
      time,
      keyboard ? keyboardIndex : undefined,
      exact,
      preview
    );
    setSelection(undefined);
    jump(target).then((resolved) => {
      if (resolved) {
        setSelection(resolved);
        if (keyboard) {
          setSelected(resolved.timestamp / data.duration);
        }
      }
    });
    setKeyboardIndex(undefined);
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
        onBlur={clearPreview}
        onClick={(event) =>
          seek(event.detail ? fraction(event) : position, event.detail === 0)
        }
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            if (complete) {
              const adjacent =
                initial[turn.index + (event.key === "ArrowRight" ? 1 : -1)];
              if (adjacent) {
                setHover(adjacent.timestamp / data.duration);
              }
              return;
            }
            const delta = event.key === "ArrowRight" ? 1 : -1;
            setKeyboardIndex((current) =>
              Math.max(
                0,
                Math.min(data.total - 1, (current ?? turn.index) + delta)
              )
            );
          }
        }}
        onMouseLeave={clearPreview}
        onMouseMove={(event) => {
          setKeyboardIndex(undefined);
          setHover(fraction(event));
        }}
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
