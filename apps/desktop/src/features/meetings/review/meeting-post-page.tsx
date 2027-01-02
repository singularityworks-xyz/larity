import {
  type TranscriptOverview,
  timestamp,
} from "@larity/contracts/transcript";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarDays,
  Clock,
  Copy,
  RefreshCcw,
} from "lucide-react";
import { ApiError } from "../../../lib/api";
import { defaultAppearance, readAppearance } from "../../auth/appearance";
import { workspaceThemeStyle } from "../../home/workspace-theme";
import { useMeeting } from "../use-meeting";
import { reviewAccess } from "./access";
import { BriefEditor, useBriefEditor } from "./brief-editor";
import { ConversationPanel } from "./conversation-panel";
import { briefSections, briefText } from "./meeting-brief";
import { MeetingExport } from "./meeting-export";
import { RecoveredRisks } from "./review-tabs";
import { useMeetingTranscript } from "./use-meeting-transcript";
import "../../home/workspace-appearance.css";
import "./meeting-review.css";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import { ProcessingBanner } from "./processing-banner";
import { TabContent, type TabId } from "./review-tabs";
import { useMeetingInsights } from "./use-meeting-insights";
import {
  isProcessingSettled,
  useProcessingStatus,
} from "./use-processing-status";
import { useReprocess } from "./use-reprocess";

export function MeetingPostPage() {
  const { meetingId = "" } = useParams<{ meetingId: string }>();
  return <Review key={meetingId} meetingId={meetingId} />;
}

function useReviewRefresh(meetingId: string) {
  const queryClient = useQueryClient();
  const { data: status, dataUpdatedAt } = useProcessingStatus(meetingId);
  const settled = isProcessingSettled(status);
  const previous = useRef<typeof status>(undefined);
  const reprocessedAt = useRef<number | null>(null);

  useEffect(() => {
    const before = previous.current;
    previous.current = status;
    const reprocessed =
      reprocessedAt.current !== null &&
      dataUpdatedAt > reprocessedAt.current &&
      settled;
    if (reprocessed) {
      reprocessedAt.current = null;
    }
    if (
      reprocessed ||
      (before &&
        before.steps.summary !== "done" &&
        status?.steps.summary === "done")
    ) {
      queryClient.invalidateQueries({
        queryKey: ["meeting-insights", meetingId],
      });
    }
    if (
      reprocessed ||
      (before &&
        before.steps.transcribe !== "done" &&
        status?.steps.transcribe === "done")
    ) {
      queryClient.invalidateQueries({
        queryKey: ["meeting-transcript", meetingId],
      });
    }
  }, [status, dataUpdatedAt, settled, meetingId, queryClient]);

  const handleReprocessSuccess = useCallback(() => {
    reprocessedAt.current = dataUpdatedAt;
  }, [dataUpdatedAt]);

  return { status, settled, handleReprocessSuccess };
}

function useTranscriptPublicationRecovery(
  transcript: ReturnType<typeof useMeetingTranscript>,
  published: boolean
) {
  const retried = useRef(false);
  const { error, refetch } = transcript;
  useEffect(() => {
    // The first page can race the transaction that publishes a completed transcript.
    if (
      published &&
      !retried.current &&
      error instanceof ApiError &&
      error.status === 404
    ) {
      retried.current = true;
      refetch({ cancelRefetch: false });
    }
  }, [published, error, refetch]);
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Review owns the document tabs and their export actions.
function Review({ meetingId }: { meetingId: string }) {
  const navigate = useNavigate();
  const { data: meeting } = useMeeting(meetingId);
  const transcript = useMeetingTranscript(meetingId);
  const data = transcript.data?.overview;
  const [speaker, setSpeaker] = useState("");
  const [search, setSearch] = useState("");
  const { state } = useLocation();
  const [activeTab, setActiveTab] = useState<TabId>("transcript");
  const selectSpeaker = useCallback((name: string) => {
    setSpeaker(name);
    setActiveTab("transcript");
  }, []);

  const {
    data: insights,
    isLoading: insightsLoading,
    error: insightsError,
  } = useMeetingInsights(meetingId);
  const reprocess = useReprocess(meetingId);

  const access = reviewAccess(useProcessingStatus(meetingId), insightsError);
  const { status, settled, handleReprocessSuccess } =
    useReviewRefresh(meetingId);
  useTranscriptPublicationRecovery(
    transcript,
    status?.steps.transcribe === "done"
  );

  const clientName = meeting?.client?.name || state?.clientName;
  const title = meeting?.title || state?.meetingTitle || "Meeting review";
  const date = meeting?.scheduledAt || meeting?.createdAt;
  const duration = data?.duration || null;
  const generated = useMemo(() => briefSections(insights), [insights]);
  const editor = useBriefEditor(meetingId, generated);
  const sections =
    activeTab === "brief" ? editor.output : editor.latestSections;
  const metrics = [
    { id: "decisions", label: "Decisions", value: insights?.decisions.length },
    { id: "tasks", label: "Tasks", value: insights?.tasks.length },
    {
      id: "questions",
      label: "Questions",
      value: insights?.openQuestions.length,
    },
    {
      id: "points",
      label: "Highlights",
      value: insights?.importantPoints.length,
    },
  ] as const;
  if (access !== "ready") {
    return (
      <main
        className="fixed inset-x-0 top-9 bottom-0 grid place-content-center bg-bg p-6"
        role="status"
      >
        {access === "checking"
          ? "Checking meeting access…"
          : "Meeting review is unavailable."}
      </main>
    );
  }
  const active = metrics.find((metric) => metric.id === activeTab);
  return (
    <main
      className="workspace-shell meeting-review"
      style={workspaceThemeStyle(
        readAppearance()?.appearance ?? defaultAppearance
      )}
    >
      <header className="review-header">
        <button
          aria-label="Go back"
          className="review-back"
          onClick={() => navigate(-1)}
          type="button"
        >
          <ArrowLeft size={18} />
        </button>
        <div className="review-title">
          <h1 title={title}>{title}</h1>
          <div>
            <span>{clientName}</span>
            {date && (
              <span>
                <CalendarDays size={13} />
                {new Date(date).toLocaleString(undefined, {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </span>
            )}
            {duration != null && (
              <span>
                <Clock size={13} />
                {timestamp(duration)}
              </span>
            )}
          </div>
        </div>
        <nav aria-label="Meeting review">
          {(["transcript", "brief", "notes"] as const).map((tab) => (
            <button
              aria-pressed={activeTab === tab}
              key={tab}
              onClick={() => setActiveTab(tab)}
              type="button"
            >
              {tab.charAt(0).toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </nav>
        <div className="review-actions">
          <CopyBrief sections={sections} title={title} />
          <MeetingExport
            client={clientName}
            date={date}
            duration={duration}
            meetingId={meetingId}
            sections={sections}
            title={title}
            transcript={transcript.data}
          />
        </div>
      </header>
      <ProcessingBanner
        onReprocessSuccess={handleReprocessSuccess}
        reprocess={reprocess}
        status={status}
      />
      <div className="review-body">
        <aside>
          {activeTab === "brief" ? (
            <nav aria-label="Brief sections" className="brief-outline">
              <h2>In this brief</h2>
              {editor.sections.map(({ heading }) => (
                <button
                  key={heading}
                  onClick={() =>
                    document
                      .getElementById(`brief-${heading}`)
                      ?.scrollIntoView({ block: "start" })
                  }
                  type="button"
                >
                  {heading}
                </button>
              ))}
            </nav>
          ) : (
            <section className="review-recap">
              <h2>At a glance</h2>
              <p>
                {sections.find((s) => s.heading === "Summary")?.items[0]
                  ?.label || "No summary available yet."}
              </p>
              <button onClick={() => setActiveTab("brief")} type="button">
                Read brief <ArrowUpRight size={14} />
              </button>
            </section>
          )}
          <div className="review-metrics">
            {metrics.map((metric) => (
              <button
                aria-pressed={activeTab === metric.id}
                key={metric.id}
                onClick={() => setActiveTab(metric.id)}
                type="button"
              >
                <span>
                  {metric.label}
                  <ArrowUpRight size={14} />
                </span>
                <strong>{metric.value ?? "—"}</strong>
              </button>
            ))}
          </div>

          <ReviewSpeakers
            onSelect={selectSpeaker}
            overview={data}
            speaker={speaker}
          />
          <section>
            <h2>Follow-up</h2>
            {insights?.tasks.slice(0, 4).map((task) => (
              <button
                className="review-task"
                key={task.id}
                onClick={() => setActiveTab("tasks")}
                type="button"
              >
                {task.title}
                <ArrowUpRight size={14} />
              </button>
            ))}
            {!insights?.tasks.length && <p>No tasks yet</p>}
          </section>
          {settled && (
            <button
              className="review-retry"
              disabled={reprocess.isPending}
              onClick={() =>
                reprocess.mutate(undefined, {
                  onSuccess: handleReprocessSuccess,
                })
              }
              type="button"
            >
              <RefreshCcw size={13} />
              {reprocess.isPending ? "Re-queuing…" : "Reprocess"}
            </button>
          )}
          {reprocess.error && <p role="alert">{reprocess.error.message}</p>}
        </aside>
        <section className="review-panel">
          {activeTab === "transcript" ? (
            <ConversationPanel
              clearSpeaker={() => setSpeaker("")}
              failed={transcript.isError}
              loading={transcript.isLoading}
              meetingId={meetingId}
              retry={() => transcript.refetch()}
              root={transcript.data}
              search={search}
              setSearch={setSearch}
              speaker={speaker}
            />
          ) : (
            <div className="review-detail" key={activeTab}>
              {activeTab === "brief" && (
                <RecoveredRisks review={insights?.recovery} />
              )}
              {activeTab === "brief" ? (
                <BriefEditor editor={editor} />
              ) : (
                <>
                  <h2>{active?.label ?? "Notes"}</h2>
                  <TabContent
                    activeTab={activeTab}
                    insights={insights}
                    insightsLoading={insightsLoading}
                    meetingId={meetingId}
                  />
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

const ReviewSpeakers = memo(function ReviewSpeakers({
  overview,
  speaker,
  onSelect,
}: {
  overview?: TranscriptOverview;
  speaker: string;
  onSelect: (name: string) => void;
}) {
  const people = overview?.people ?? [];
  const timed = overview?.timed;
  return (
    <section>
      <h2>Speakers</h2>
      <small>{timed ? "Share of speaking time" : "Share of words"}</small>
      {people.map((person, index) => (
        <button
          aria-pressed={speaker === person.name}
          className="review-speaker"
          data-color={index % 4}
          key={person.name}
          onClick={() => onSelect(speaker === person.name ? "" : person.name)}
          type="button"
        >
          <span>
            {person.name}
            <strong>{person.share}%</strong>
          </span>
          <i>
            <b style={{ width: `${person.share}%` }} />
          </i>
        </button>
      ))}
      {!people.length && <p>Speaker data unavailable</p>}
    </section>
  );
});

function CopyBrief({
  sections,
  title,
}: {
  sections: ReturnType<typeof briefSections>;
  title: string;
}) {
  const [label, setLabel] = useState("Copy brief");
  useEffect(() => {
    if (label === "Copy brief") {
      return;
    }
    const timer = window.setTimeout(() => setLabel("Copy brief"), 2000);
    return () => window.clearTimeout(timer);
  }, [label]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(`${title}\n\n${briefText(sections)}`);
      setLabel("Copied");
    } catch {
      setLabel("Copy failed");
    }
  }
  return (
    <button
      aria-live="polite"
      className="review-copy"
      disabled={!sections.length}
      onClick={copy}
      type="button"
    >
      <Copy size={14} />
      {label}
    </button>
  );
}
