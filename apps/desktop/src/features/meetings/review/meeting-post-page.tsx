import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  FileDigit,
  FileText,
  HelpCircle,
  ListTodo,
  MessageSquare,
  RefreshCcw,
  Target,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { buttonClass, cx } from "../../../lib/ui";
import { reviewAccess } from "./access";
import { ProcessingBanner } from "./processing-banner";
import { type Tab, TabContent, type TabId } from "./review-tabs";
import { SpeechActivity } from "./speech-activity";
import { useMeetingInsights } from "./use-meeting-insights";
import {
  isProcessingComplete,
  isProcessingSettled,
  useProcessingStatus,
} from "./use-processing-status";
import { useReprocess } from "./use-reprocess";

export function MeetingPostPage() {
  const { meetingId = "" } = useParams<{ meetingId: string }>();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<TabId>("brief");
  const documentHeading = useRef<HTMLHeadingElement>(null);
  function showDocument(id: TabId) {
    setActiveTab(id);
    documentHeading.current?.scrollIntoView({ block: "nearest" });
  }
  const queryClient = useQueryClient();

  const review = useMeetingInsights(meetingId);
  const { data: insights, isLoading: insightsLoading } = review;
  const reprocess = useReprocess(meetingId);

  const processing = useProcessingStatus(meetingId);
  const { data: status } = processing;
  const access = reviewAccess(processing, review.error);

  const settled = isProcessingSettled(status);
  const complete = isProcessingComplete(status);
  const hasInvalidatedRef = useRef(false);

  useEffect(() => {
    if (access === "unavailable") {
      queryClient.invalidateQueries({ queryKey: ["meetings"] });
      return;
    }
    if (access === "ready" && complete && !hasInvalidatedRef.current) {
      hasInvalidatedRef.current = true;
      queryClient.invalidateQueries({
        queryKey: ["meeting-insights", meetingId],
      });
      queryClient.invalidateQueries({
        queryKey: ["meeting-transcript", meetingId],
      });
    }
  }, [access, complete, meetingId, queryClient]);

  const tabs: Tab[] = useMemo(
    () => [
      { id: "brief", label: "Read brief", icon: FileText },
      { id: "transcript", label: "Transcript", icon: MessageSquare },
      { id: "notes", label: "Notes", icon: FileDigit },
      {
        id: "decisions",
        label: "Decisions",
        icon: Target,
        count: insights?.decisions?.length,
      },
      {
        id: "tasks",
        label: "Tasks",
        icon: ListTodo,
        count: insights?.tasks?.length,
      },
      {
        id: "questions",
        label: "Questions",
        icon: HelpCircle,
        count: insights?.openQuestions?.length,
      },
      {
        id: "points",
        label: "Highlights",
        icon: Zap,
        count: insights?.importantPoints?.length,
      },
    ],
    [
      insights?.decisions?.length,
      insights?.tasks?.length,
      insights?.openQuestions?.length,
      insights?.importantPoints?.length,
    ]
  );

  const handleReprocessSuccess = useCallback(() => {
    hasInvalidatedRef.current = false;
  }, []);

  if (access === "checking") {
    return (
      <p className="mt-16 text-center text-fg-muted text-sm" role="status">
        Checking meeting access…
      </p>
    );
  }
  if (access !== "ready") {
    const unavailable = access === "unavailable";
    return (
      <main className="mx-auto mt-16 flex max-w-md flex-col items-center gap-3 text-center">
        <h1 className="font-semibold text-fg text-xl">
          {unavailable ? "Meeting unavailable" : "Couldn’t load this review"}
        </h1>
        <p className="text-fg-muted text-sm" role="status">
          {unavailable
            ? "This meeting may have been removed or your access may have changed. Ask the host to check the participant list."
            : "Check your connection and try again."}
        </p>
        <div className="flex gap-2">
          <button
            className={buttonClass({ variant: "secondary" })}
            onClick={() => navigate("/home")}
            type="button"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to home
          </button>
          {!unavailable && (
            <button
              className={buttonClass({ variant: "primary" })}
              disabled={processing.isFetching || review.isFetching}
              onClick={() => {
                processing.refetch();
                review.refetch();
              }}
              type="button"
            >
              Try again
            </button>
          )}
        </div>
      </main>
    );
  }
  return (
    <div className="absolute inset-0 overflow-auto bg-bg pt-12 text-fg">
      <div className="mx-auto max-w-[1180px] px-5 pb-12 md:px-9">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-border border-b pb-4">
          <button
            className="flex items-center gap-2 font-medium text-sm text-text-secondary hover:text-fg"
            onClick={() => navigate(-1)}
            type="button"
          >
            <ArrowLeft className="size-4" />
            Back to meetings
          </button>
          {settled && (
            <div className="flex items-center gap-3">
              {reprocess.error && (
                <span className="text-danger text-xs" role="alert">
                  {reprocess.error.message}
                </span>
              )}
              <button
                className={buttonClass({ variant: "secondary" })}
                disabled={reprocess.isPending}
                onClick={() =>
                  reprocess.mutate(undefined, {
                    onSuccess: handleReprocessSuccess,
                  })
                }
                type="button"
              >
                <RefreshCcw
                  className={cx(
                    "size-3.5",
                    reprocess.isPending && "animate-spin"
                  )}
                />
                {reprocess.isPending ? "Re-queuing…" : "Reprocess"}
              </button>
            </div>
          )}
        </header>
        <main className="grid items-start gap-7 md:grid-cols-[244px_minmax(0,1fr)] lg:gap-12">
          <aside className="space-y-5 md:sticky md:top-5 md:max-h-[calc(100vh-5rem)] md:overflow-auto">
            <h1 className="font-bold font-heading text-2xl tracking-tight">
              Meeting review
            </h1>
            <ProcessingBanner
              onReprocessSuccess={handleReprocessSuccess}
              reprocess={reprocess}
              status={status}
            />
            <nav
              aria-label="Meeting documents"
              className="flex flex-wrap gap-1 md:flex-col"
            >
              {tabs.slice(0, 3).map(({ id, icon: Icon, label }) => (
                <button
                  aria-pressed={id === activeTab}
                  className={cx(
                    "flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-left font-medium text-sm transition-colors",
                    id === activeTab
                      ? "bg-fg text-bg"
                      : "text-text-secondary hover:bg-bg-overlay"
                  )}
                  key={id}
                  onClick={() => showDocument(id)}
                  type="button"
                >
                  <Icon className="size-4" />
                  {label}
                </button>
              ))}
            </nav>
            <nav
              aria-label="Meeting insights"
              className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-2"
            >
              {tabs.slice(3).map(({ id, icon: Icon, label, count }) => (
                <button
                  aria-pressed={id === activeTab}
                  className={cx(
                    "flex flex-col rounded-xl border px-3.5 py-3 text-left transition-colors",
                    id === activeTab
                      ? "border-accent bg-accent-muted"
                      : "border-border bg-bg-elevated hover:border-border-strong"
                  )}
                  key={id}
                  onClick={() => showDocument(id)}
                  type="button"
                >
                  <span className="flex w-full items-center justify-between font-bold font-heading text-2xl tabular-nums">
                    {count ?? "—"}
                    <Icon className={cx("size-4", metricColor[id])} />
                  </span>
                  <span className="mt-1 font-medium text-text-secondary text-xs">
                    {label}
                  </span>
                </button>
              ))}
            </nav>
          </aside>
          <section className="min-w-0 space-y-5">
            <SpeechActivity meetingId={meetingId} />
            <div className="rounded-2xl border border-border bg-bg-elevated px-5 py-7 sm:px-9 lg:px-12 lg:py-10">
              <h2
                className="mx-auto mb-6 max-w-[640px] scroll-mt-8 font-bold font-heading text-3xl tracking-tight"
                ref={documentHeading}
              >
                {activeTab === "brief"
                  ? "Meeting brief"
                  : tabs.find((t) => t.id === activeTab)?.label}
              </h2>
              <TabContent
                activeTab={activeTab}
                insights={insights}
                insightsLoading={insightsLoading}
                key={activeTab}
                meetingId={meetingId}
              />
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
const metricColor: Partial<Record<TabId, string>> = {
  decisions: "text-teal-600",
  tasks: "text-blue-500",
  questions: "text-amber-600",
  points: "text-rose-500",
};
