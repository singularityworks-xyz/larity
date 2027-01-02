import {
  Bell,
  Bookmark,
  ChevronsDown,
  CircleCheck,
  FileText,
  ListChecks,
  Search,
} from "lucide-react";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Dropdown } from "../../../components/dropdown";
import { cx } from "../../../lib/ui";
import { AlertCard } from "../alerts/alert-card";
import type { MeetingAlert } from "../alerts/types";
import { LiveAvatar } from "./live-avatar";
import { LiveActions } from "./live-workspace";
import type { LivePendingUtterance, LiveUtterance } from "./types";

function formatUtteranceClock(meetingStartMs: number, ts: number): string {
  const delta = Math.max(0, ts - meetingStartMs);
  const totalSec = Math.floor(delta / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const TranscriptRow = memo(function TranscriptRow({
  row,
  meetingStartedAtMs,
  showSpeaker = true,
  bookmarked,
  onBookmark,
}: {
  row: LiveUtterance;
  meetingStartedAtMs: number;
  showSpeaker?: boolean;
  bookmarked?: boolean;
  onBookmark?: (id: string) => void;
}) {
  const clock = formatUtteranceClock(meetingStartedAtMs, row.timestamp);
  const actions = useContext(LiveActions);
  return (
    <article className="live-transcript-row" id={`utterance-${row.id}`}>
      <LiveAvatar name={row.speakerName} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-3">
          {showSpeaker && (
            <strong
              className="truncate"
              title={
                row.confidence === undefined
                  ? undefined
                  : "Speaker confidence " +
                    Math.round(row.confidence * 100) +
                    "%"
              }
            >
              {row.speakerName || "Unknown speaker"}
            </strong>
          )}
          {row.speakerType === "team_self" && <small>You</small>}
          <time>{clock}</time>
          {onBookmark && (
            <button
              aria-label={`Bookmark at ${clock}`}
              aria-pressed={bookmarked}
              className="live-bookmark"
              onClick={() => onBookmark(row.id)}
              type="button"
            >
              <Bookmark fill={bookmarked ? "currentColor" : "none"} size={16} />
            </button>
          )}
        </div>
        <p>{row.text}</p>
        {row.isCommitment && (
          <button
            className="live-reference"
            onClick={() => actions?.openPanel("Insights")}
            type="button"
          >
            <CircleCheck size={14} />
            Commitment captured
          </button>
        )}
        {row.hasMemory && <small className="ml-2">Remembered</small>}
        {row.hasAlert && (
          <button
            className="live-reference live-risk"
            onClick={() => actions?.openPanel("Insights")}
            type="button"
          >
            View alert
          </button>
        )}
      </div>
    </article>
  );
});

type StreamMode = "full" | "commitments" | "alerts" | "highlights";

function captureChannelLabel(channel: number): string {
  return channel === 0 ? "Mic" : "System";
}

interface TranscriptStreamProps {
  alertHistory?: MeetingAlert[];
  bookmarkKey?: string;
  livePartial?: { text: string; ts: number; channel: number } | null;
  meetingStartedAtMs: number;
  onConsumedScrollTarget: () => void;
  pendingFinals?: LivePendingUtterance[];
  scrollTargetId: string | null;
  utterances: LiveUtterance[];
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: complex component, would benefit from refactor
export function TranscriptStream({
  meetingStartedAtMs,
  utterances,
  scrollTargetId,
  onConsumedScrollTarget,
  pendingFinals = [],
  livePartial = null,
  alertHistory = [],
  bookmarkKey,
}: TranscriptStreamProps) {
  const rootRef = useRef<HTMLElement>(null);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [mode, setMode] = useState<StreamMode>("full");
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);

  const [bookmarks, setBookmarks] = useState<Set<string>>(() => {
    if (bookmarkKey) {
      try {
        const stored: unknown = JSON.parse(
          localStorage.getItem(bookmarkKey) ?? "[]"
        );
        if (Array.isArray(stored)) {
          return new Set(
            stored.filter((id): id is string => typeof id === "string")
          );
        }
      } catch {
        // The user can still bookmark during this session.
      }
    }
    return new Set();
  });
  const [bookmarkError, setBookmarkError] = useState(false);
  const toggleBookmark = useCallback(
    (id: string) => {
      const next = new Set(bookmarks);
      if (!next.delete(id)) {
        next.add(id);
      }
      setBookmarks(next);
      if (bookmarkKey) {
        try {
          localStorage.setItem(bookmarkKey, JSON.stringify([...next]));
          setBookmarkError(false);
        } catch {
          setBookmarkError(true);
        }
      }
    },
    [bookmarkKey, bookmarks]
  );

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query && mode === "full") {
      return utterances;
    }
    return utterances.filter(
      (row) =>
        (mode !== "commitments" || row.isCommitment) &&
        (mode !== "highlights" || bookmarks.has(row.id)) &&
        (!query ||
          `${row.speakerName} ${row.text}`.toLowerCase().includes(query))
    );
  }, [bookmarks, mode, search, utterances]);

  const showLiveTail =
    mode === "full" &&
    !search.trim() &&
    (pendingFinals.length > 0 || Boolean(livePartial?.text?.trim()));

  const listIsEmpty =
    (mode !== "alerts" && visible.length === 0 && !showLiveTail) ||
    (mode === "alerts" && alertHistory.length === 0);

  const scrollToBottom = useCallback(() => {
    const el = rootRef.current;
    if (!el) {
      return;
    }
    el.scrollTop = el.scrollHeight;
    setPinnedToBottom(true);
  }, []);

  const handleScroll = useCallback(() => {
    const el = rootRef.current;
    if (!el) {
      return;
    }
    const threshold = 96;
    setPinnedToBottom(
      el.scrollHeight - el.scrollTop - el.clientHeight < threshold
    );
  }, []);

  useLayoutEffect(() => {
    if (!scrollTargetId) {
      return;
    }
    if (mode !== "full" || search) {
      setMode("full");
      setSearch("");
      return;
    }
    setPinnedToBottom(false);
    const node = document.getElementById(`utterance-${scrollTargetId}`);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      node?.scrollIntoView({ block: "center" });
      onConsumedScrollTarget();
      return;
    }
    node?.scrollIntoView({ behavior: "smooth", block: "center" });
    node?.animate(
      [
        {
          backgroundColor: "var(--accent-subtle)",
          outline: "1px solid rgba(124,92,255,0.3)",
        },
        { backgroundColor: "transparent", outline: "1px solid transparent" },
      ],
      { duration: 1400, easing: "ease-out", fill: "both" }
    );
    onConsumedScrollTarget();
  }, [scrollTargetId, onConsumedScrollTarget, mode, search]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: visible.length, pendingFinals.length and livePartial trigger refire on new content
  useEffect(() => {
    if (!pinnedToBottom) {
      return;
    }
    scrollToBottom();
  }, [
    pinnedToBottom,
    scrollToBottom,
    visible.length,
    pendingFinals.length,
    livePartial?.text,
  ]);

  useLayoutEffect(() => {
    const viewport = rootRef.current;
    if (
      !(viewport && pinnedToBottom) ||
      mode !== "full" ||
      search ||
      scrollTargetId
    ) {
      return;
    }
    const observer = new ResizeObserver(() => {
      viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(viewport);
    if (viewport.firstElementChild) {
      observer.observe(viewport.firstElementChild);
    }
    return () => observer.disconnect();
  }, [mode, pinnedToBottom, search, scrollTargetId]);
  const showJump = !pinnedToBottom && (visible.length > 0 || showLiveTail);

  const commitmentsByBlock: { speaker: string; rows: typeof visible }[] = [];
  if (mode === "commitments") {
    let currentSpeaker = "";
    let currentBlock: typeof visible = [];
    for (const row of visible) {
      if (row.speakerName === currentSpeaker) {
        currentBlock.push(row);
      } else {
        if (currentBlock.length > 0) {
          commitmentsByBlock.push({
            speaker: currentSpeaker,
            rows: currentBlock,
          });
        }
        currentSpeaker = row.speakerName || "Unknown";
        currentBlock = [row];
      }
    }
    if (currentBlock.length > 0) {
      commitmentsByBlock.push({ speaker: currentSpeaker, rows: currentBlock });
    }
  }

  const actions = useContext(LiveActions);
  // biome-ignore lint/style/useAtIndex: desktop targets ES2021.
  const latest = utterances[utterances.length - 1];
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {actions?.toolbar &&
        createPortal(
          <>
            <Dropdown<StreamMode>
              aria-label="Transcript view"
              className="live-view-picker"
              onValueChange={(value) => {
                setMode(value);
                setSearch("");
                setSearchOpen(false);
              }}
              options={[
                { value: "full", label: "Transcript" },
                { value: "commitments", label: "Commitments" },
                { value: "alerts", label: `Alerts · ${alertHistory.length}` },
                { value: "highlights", label: "Highlights" },
              ]}
              value={mode}
            />
            {mode !== "alerts" && (
              <button
                aria-expanded={searchOpen}
                aria-label="Search transcript"
                className="live-control"
                onClick={() => {
                  setSearchOpen(!searchOpen);
                  setSearch("");
                }}
                type="button"
              >
                <Search size={17} />
              </button>
            )}
          </>,
          actions.toolbar
        )}
      {actions?.footer &&
        latest &&
        bookmarkKey &&
        createPortal(
          <button
            aria-pressed={bookmarks.has(latest.id)}
            className="live-control"
            onClick={() => toggleBookmark(latest.id)}
            type="button"
          >
            <Bookmark
              fill={bookmarks.has(latest.id) ? "currentColor" : "none"}
              size={16}
            />
            {bookmarks.has(latest.id) ? "Highlighted" : "Highlight"}
          </button>,
          actions.footer
        )}
      {bookmarkError && (
        <p className="px-3 text-danger-fg text-xs" role="alert">
          Highlights couldn’t be saved on this device.
        </p>
      )}
      {searchOpen && (
        <input
          aria-label="Search this meeting"
          autoFocus
          className="mx-3 my-2 rounded-lg border border-border px-3 py-2"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search this meeting"
          type="search"
          value={search}
        />
      )}
      <div className="relative min-h-0 flex-1">
        <section
          aria-label="Conversation results"
          className="live-transcript-scroll h-full overflow-y-auto bg-bg"
          id={`panel-${mode}`}
          onScroll={handleScroll}
          ref={rootRef}
        >
          {listIsEmpty && (
            <div className="flex flex-1 items-center justify-center py-12">
              <div className="text-center">
                {mode === "full" && (
                  <FileText
                    className="mx-auto mb-3 text-fg-subtle/40"
                    size={20}
                    strokeWidth={1}
                  />
                )}
                {mode === "commitments" && (
                  <ListChecks
                    className="mx-auto mb-3 text-fg-subtle/40"
                    size={20}
                    strokeWidth={1}
                  />
                )}
                {mode === "alerts" && (
                  <Bell
                    className="mx-auto mb-3 text-fg-subtle/40"
                    size={20}
                    strokeWidth={1}
                  />
                )}
                <p className="font-medium text-[12px] text-fg-subtle">
                  {mode === "full" &&
                    "Transcript appears as audio is processed."}
                  {mode === "commitments" && "No commitments classified yet."}
                  {mode === "alerts" && "No alerts have fired this session."}
                  {mode === "highlights" && "No bookmarked moments."}
                </p>
              </div>
            </div>
          )}

          {!listIsEmpty && mode === "alerts" && (
            <div className="mx-auto flex max-w-2xl flex-col gap-2 px-4 py-3">
              <div className="sticky top-0 z-10 flex items-center justify-between border-border-subtle border-b bg-bg px-4 py-2">
                <span className="font-medium text-[10px] text-fg-subtle uppercase tracking-[0.06em]">
                  Alert history · {alertHistory.length} total
                </span>
                <span className="font-mono text-[10px] text-fg-subtle">
                  This session
                </span>
              </div>
              {[...alertHistory].reverse().map((alert) => (
                <AlertCard
                  alert={alert}
                  expandedId={expandedAlertId}
                  isHistoryView
                  key={alert.id}
                  onToggleExpand={(id) =>
                    setExpandedAlertId((prev) => (prev === id ? null : id))
                  }
                />
              ))}
            </div>
          )}

          {!listIsEmpty && (mode === "full" || mode === "highlights") && (
            <div className="live-feed">
              <div
                aria-label="Final transcript"
                aria-relevant="additions"
                role="log"
              >
                {visible.map((row) => (
                  <TranscriptRow
                    bookmarked={bookmarks.has(row.id)}
                    key={row.id}
                    meetingStartedAtMs={meetingStartedAtMs}
                    onBookmark={bookmarkKey ? toggleBookmark : undefined}
                    row={row}
                  />
                ))}
              </div>
              {showLiveTail &&
                pendingFinals.map((row) => (
                  <div
                    className="live-tail grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 py-2 opacity-60"
                    key={row.key}
                  >
                    <div
                      aria-hidden
                      className="flex w-5 shrink-0 flex-col items-center pt-1"
                    >
                      <span className="h-[5px] w-[5px] animate-pulse rounded-[1px] bg-fg-subtle/40" />
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={cx(
                          "inline-flex h-[18px] items-center gap-[5px] rounded-[3px] border border-border-strong border-dashed bg-transparent px-[6px] font-medium font-sans text-[11px] text-fg-subtle leading-none"
                        )}
                      >
                        <span className="inline-block h-[5px] w-[5px] shrink-0 rounded-[1px] bg-fg-subtle" />
                        Processing · {captureChannelLabel(row.channel)}
                      </span>
                      <time className="font-mono text-[10px] text-fg-subtle tabular-nums">
                        {formatUtteranceClock(meetingStartedAtMs, row.ts)}
                      </time>
                    </div>
                    <p className="col-start-2 m-0 font-mono text-[13px] text-fg-muted leading-relaxed">
                      {row.text}
                    </p>
                  </div>
                ))}

              {showLiveTail && livePartial?.text?.trim() && (
                <div className="live-tail grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 py-2">
                  <div
                    aria-hidden
                    className="flex w-5 shrink-0 flex-col items-center pt-1"
                  >
                    <span
                      className="h-[5px] w-[5px] rounded-[1px] bg-accent"
                      style={{
                        animation: "speak-pulse 1s ease-in-out infinite",
                      }}
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={cx(
                        "inline-flex h-[18px] items-center gap-[5px] rounded-[3px] border border-white/[0.12] border-dashed bg-transparent px-[6px] font-medium font-sans text-[11px] text-fg-muted leading-none"
                      )}
                    >
                      <span className="inline-block h-[5px] w-[5px] shrink-0 animate-pulse rounded-[1px] bg-accent" />
                      Speaking · {captureChannelLabel(livePartial.channel)}
                    </span>
                    <time className="font-mono text-[10px] text-fg-subtle tabular-nums">
                      {formatUtteranceClock(meetingStartedAtMs, livePartial.ts)}
                    </time>
                  </div>

                  <p className="col-start-2 m-0 font-mono text-[13px] text-fg-muted leading-relaxed after:ml-0.5 after:animate-pulse after:font-medium after:text-accent after:content-['▍']">
                    {livePartial.text}
                  </p>
                </div>
              )}
            </div>
          )}

          {!listIsEmpty && mode === "commitments" && (
            <div className="pb-4">
              {commitmentsByBlock.map(({ speaker, rows }, i) => (
                <div key={`${speaker}-${rows[0]?.id ?? i}`}>
                  <div className="sticky top-0 z-10 flex items-center gap-2 border-border-subtle border-b bg-bg px-5 py-1.5">
                    <strong>{speaker}</strong>
                    <span className="font-mono text-[10px] text-fg-subtle">
                      {rows.length} commitment{rows.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className="pl-2">
                    {rows.map((row) => (
                      <TranscriptRow
                        key={row.id}
                        meetingStartedAtMs={meetingStartedAtMs}
                        row={row}
                        showSpeaker={false}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {showJump && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
            <button
              className={cx(
                "pointer-events-auto inline-flex h-7 items-center gap-1.5 rounded-[5px] px-3",
                "border border-border-strong/50 bg-bg-elevated/90 backdrop-blur-sm",
                "font-medium text-[11px] text-fg-muted shadow-[var(--shadow-popover)]",
                "transition-all duration-150 hover:border-border-strong hover:text-fg"
              )}
              onClick={scrollToBottom}
              type="button"
            >
              <ChevronsDown size={12} strokeWidth={2} />
              Jump to now
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
