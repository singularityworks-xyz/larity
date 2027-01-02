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
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { cx } from "../../../lib/ui";
import { ProcessingBanner } from "./processing-banner";
import { type Tab, TabContent, type TabId } from "./review-tabs";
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
  const { state } = useLocation();
  const [activeTab, setActiveTab] = useState<TabId>("brief");
  const queryClient = useQueryClient();

  const { data: insights, isLoading: insightsLoading } =
    useMeetingInsights(meetingId);
  const reprocess = useReprocess(meetingId);

  const { data: status } = useProcessingStatus(meetingId);

  const settled = isProcessingSettled(status);
  const complete = isProcessingComplete(status);
  const hasInvalidatedRef = useRef(false);

  useEffect(() => {
    if (complete && !hasInvalidatedRef.current) {
      hasInvalidatedRef.current = true;
      queryClient.invalidateQueries({
        queryKey: ["meeting-insights", meetingId],
      });
      queryClient.invalidateQueries({
        queryKey: ["meeting-transcript", meetingId],
      });
    }
  }, [complete, meetingId, queryClient]);

  const tabs: Tab[] = useMemo(
    () => [
      { id: "brief", label: "Brief", icon: FileText },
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

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden bg-bg text-fg">
      <div className="mx-auto flex h-full w-full max-w-[1200px] flex-col gap-4 overflow-hidden px-4 pt-12 pb-4 sm:px-6 sm:pt-14 sm:pb-6 md:px-8 md:pt-16 md:pb-6">
        <header className="flex shrink-0 items-center justify-between gap-3 border-border border-b border-dashed pb-3 font-['DM_Sans']">
          <div className="min-w-0">
            <button
              aria-label="Go back"
              className="mb-2 flex items-center gap-1 text-fg-muted text-xs hover:text-fg"
              onClick={() => navigate(-1)}
              type="button"
            >
              <ArrowLeft size={14} />
              Back
            </button>
            <h1
              className="truncate font-semibold text-xl tracking-tight sm:text-3xl"
              title={state?.meetingTitle}
            >
              {state?.meetingTitle || "Meeting review"}
            </h1>
            <p className="mt-1 truncate text-fg-muted text-xs">
              {state?.clientName || "Post-meeting brief"}
              {complete && " · Analysis ready"}
            </p>
          </div>
          {settled && (
            <div className="flex flex-col items-end gap-2">
              {reprocess.error && (
                <span className="font-medium text-danger text-xs">
                  {reprocess.error.message}
                </span>
              )}
              <button
                className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 hover:bg-bg-subtle disabled:opacity-50"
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
                    "h-4 w-4",
                    reprocess.isPending && "animate-spin"
                  )}
                />
                <span className="font-semibold text-xs">
                  {reprocess.isPending ? "Re-queuing…" : "Reprocess"}
                </span>
              </button>
            </div>
          )}
        </header>
        <main className="relative z-10 flex w-full flex-1 flex-col gap-4 overflow-hidden md:flex-row">
          <div className="scrollbar-thin scrollbar-thumb-border-strong flex max-h-[35%] w-full shrink-0 flex-col gap-2 overflow-y-auto md:max-h-none md:w-56 md:pr-2">
            <ProcessingBanner
              onReprocessSuccess={handleReprocessSuccess}
              reprocess={reprocess}
              status={status}
            />

            <div className="flex shrink-0 gap-1 overflow-x-auto rounded-xl border border-border bg-bg-elevated p-1 md:flex-col">
              {tabs.map((tab) => {
                const isActive = activeTab === tab.id;
                const Icon = tab.icon;
                return (
                  <button
                    className={cx(
                      "relative flex shrink-0 items-center justify-between rounded-lg px-3 py-2 font-semibold text-sm transition-all duration-200 md:w-full",
                      isActive
                        ? "border border-border bg-bg-subtle text-fg shadow-sm"
                        : "text-fg-muted hover:bg-bg-subtle/50 hover:text-fg"
                    )}
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    type="button"
                  >
                    <span className="relative z-10 flex items-center gap-2">
                      <Icon
                        className={cx(
                          "h-4 w-4",
                          isActive ? "text-info" : "text-fg-muted/70"
                        )}
                      />
                      {tab.label}
                    </span>
                    {tab.count !== undefined && tab.count > 0 && (
                      <span
                        className={cx(
                          "relative z-10 ml-2 flex h-5 min-w-[20px] items-center justify-center rounded-md px-1.5 font-mono text-[10px] tabular-nums transition-colors",
                          isActive
                            ? "border border-info/20 bg-info/10 text-info"
                            : "bg-bg-emphasis/50 text-fg-muted"
                        )}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-1 flex-col overflow-hidden rounded-[16px] border border-border bg-bg-elevated shadow-sm">
            <div className="flex items-center justify-between border-border/40 border-b bg-bg-subtle/50 px-4 py-3 backdrop-blur-sm">
              <h2 className="font-semibold text-base text-fg tracking-tight">
                {tabs.find((t) => t.id === activeTab)?.label}
              </h2>
            </div>
            <div className="scrollbar-thin scrollbar-thumb-border-strong flex-1 overflow-y-auto p-4">
              <div className="fade-in animate-in duration-150" key={activeTab}>
                <TabContent
                  activeTab={activeTab}
                  insights={insights}
                  insightsLoading={insightsLoading}
                  meetingId={meetingId}
                />
              </div>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
