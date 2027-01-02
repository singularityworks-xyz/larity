import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Navigate,
  useBlocker,
  useLoaderData,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { Dropdown } from "../../../components/dropdown";
import { useAuthSession } from "../../auth/use-session";
import { AlertCard } from "../alerts/alert-card";
import { useAlertQueue } from "../alerts/use-alert-queue";
import { useOverlaySnapshot } from "../overlay/snapshot";
import { AmbientStatusBar } from "./ambient-status-bar";

const UNIDENTIFIED_SPEAKER_REGEX = /^Speaker \d+$/i;

import { api } from "../../../lib/api";
import { WS_URL } from "../../../lib/env";
import {
  buttonClass,
  codeClass,
  controlRowClass,
  cx,
  labelClass,
  panelClass,
  preClass,
  selectClass,
  statsGridClass,
  warningBannerClass,
} from "../../../lib/ui";
import { closeOverlayWindow } from "../overlay/window";
import { AudioStreamingClient } from "./capture/audio-streaming";
import { useAudioCapture } from "./capture/use-audio-capture";
import { VadManager } from "./capture/vad";
import { useMeetingLiveEvents } from "./events/use-meeting-live-events";
import { MeetingHeader } from "./meeting-header";
import { MeetingSidebar } from "./meeting-sidebar";
import { NameConfigModal } from "./name-config-modal";
import { useMeetingConnection } from "./session/use-meeting-connection";
import { TopicsTimeline } from "./topics-timeline";
import { TranscriptStream } from "./transcript-stream";
import type { LiveTopic, LiveUtterance } from "./types";

interface MeetingLocationState {
  allowNameCustomization?: boolean;
  clientName?: string;
  inputId?: string;
  meetingId?: string;
  meetingTitle?: string;
  microphone?: boolean;
  output?: { id: string; name: string };
  pendingAgenda?: Array<{ id: string; text: string }>;
  role?: "host" | "participant";
  startedAt?: number;
  systemAudio?: boolean;
  websocketUrl?: string;
}

import type { liveSessionLoader } from "../../../routes/_guard";
import { useClientMembers } from "../../clients/use-client-members";
import { useConfirmSpeakerMapping } from "../use-confirm-speaker-mapping";
import { useMeeting } from "../use-meeting";
import { matchesAdmission } from "./session/admission";

function getSystemEventBannerClass(
  severity: "info" | "warning" | "error"
): string {
  if (severity === "error") {
    return "rounded-[var(--radius-0)] border border-danger-fg bg-danger-bg p-3 text-xs font-medium text-danger-fg flex items-start justify-between gap-2";
  }
  if (severity === "warning") {
    return "rounded-[var(--radius-0)] border border-warning-fg bg-warning-bg p-3 text-xs font-medium text-warning-fg flex items-start justify-between gap-2";
  }
  return "rounded-[var(--radius-0)] border border-border bg-bg-elevated p-3 text-xs font-medium text-fg-muted flex items-start justify-between gap-2";
}

function getSystemEventSourceLabel(
  source: "deepgram" | "generalcompute" | "gemini"
): string {
  if (source === "deepgram") {
    return "STT";
  }
  if (source === "generalcompute") {
    return "AI Classifier";
  }
  return "AI Reasoner";
}

export function MeetingPage() {
  const { sessionId } = useParams();
  const { state } = useLocation();
  const { userId, status } = useLoaderData<typeof liveSessionLoader>();
  if (
    !sessionId ||
    sessionId !== status.sessionId ||
    !matchesAdmission(state, status, userId, WS_URL)
  ) {
    return (
      <Navigate
        replace
        to={`/meetings/join?sessionId=${encodeURIComponent(sessionId ?? "")}`}
      />
    );
  }
  return (
    <LiveSession
      key={sessionId}
      role={state.role}
      wsBaseUrl={state.websocketUrl}
    />
  );
}
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: pre-existing, refactor deferred
function LiveSession({
  role,
  wsBaseUrl,
}: {
  role: "host" | "participant";
  wsBaseUrl: string;
}) {
  const navigate = useNavigate();
  const { sessionId = "" } = useParams();
  const location = useLocation();
  const session = useAuthSession();

  const state = (location.state ?? {}) as MeetingLocationState;
  const { status: sessionStatus, userId } =
    useLoaderData<typeof liveSessionLoader>();
  const meetingId = sessionStatus.meetingId;
  const { data: meetingData } = useMeeting(meetingId);
  const { data: members = [] } = useClientMembers(meetingData?.clientId ?? "");
  const confirmSpeakerMapping = useConfirmSpeakerMapping();
  const mapSpeaker = confirmSpeakerMapping.mutateAsync;
  useEffect(() => {
    let active = true;
    const release = listen<{
      sessionId: string;
      requestId: string;
      clientMemberId: string;
      deepgramIndex: string;
    }>("overlay:map", ({ payload }) => {
      if (!(active && meetingId) || payload.sessionId !== sessionId) {
        return;
      }
      const reply = (saved: boolean) =>
        emit(`mapping:${payload.requestId}`, saved);
      mapSpeaker({
        meetingId,
        clientMemberId: payload.clientMemberId,
        deepgramIndex: payload.deepgramIndex,
      })
        .then(
          () => reply(true),
          () => reply(false)
        )
        .catch(() => undefined);
    });
    return () => {
      active = false;
      release.then((fn) => fn()).catch(() => undefined);
    };
  }, [sessionId, meetingId, mapSpeaker]);
  const accountName = session.user?.name ?? "";
  const initialAllowNameCustomization = state.allowNameCustomization ?? true;

  const clientDisplayName = state.clientName ?? "Client";
  const meetingDisplayTitle = state.meetingTitle ?? "Live meeting";
  const [fallbackStart] = useState(Date.now);
  const meetingStartedAtMs =
    sessionStatus.startedAt ?? state.startedAt ?? fallbackStart;

  const [configuredName, setConfiguredName] = useState<string | null>(
    initialAllowNameCustomization ? null : accountName
  );
  const [allowNameCustomization, setAllowNameCustomization] = useState(
    initialAllowNameCustomization
  );
  const displayName = configuredName ?? accountName;

  // Initial name only: renames sync into the client via the setIdentity
  // effect below, so the memoized client must not rebuild when the name
  // changes (that tore down WS/capture/VAD/overlay mid-meeting, P1.12).
  // initialDisplayName never changes, keeping this memo stable.
  const [initialDisplayName] = useState(displayName);

  const streamingClient = useMemo(
    () =>
      new AudioStreamingClient({
        wsBaseUrl,
        userId,
        userName: initialDisplayName,
        role,
      }),
    [role, userId, wsBaseUrl, initialDisplayName]
  );

  const vadManager = useMemo(() => new VadManager(), []);
  const isHost = role === "host";

  const [scrollTargetId, setScrollTargetId] = useState<string | null>(null);
  const [alertsMuted, setAlertsMuted] = useState(false);
  const [warning, setWarning] = useState("");
  const {
    devices,
    refreshDevices,
    refreshingDevices,
    upload,
    framesReceived,
    isStreamActive,
    lastTs,
    micDeviceId,
    outputs,
    sysDeviceId,
    setSysDeviceId,
    setMicDeviceId,
    startCapture,
    status,
    stopCapture,
    syncFrameMetrics,
  } = useAudioCapture({
    initialOutput: state.output?.id,
    initialInput: state.inputId,
    microphone: state.microphone,
    systemAudio: state.systemAudio,
    role,
    sessionId,
    setWarning,
    streamingClient,
  });
  const [isBusy, setIsBusy] = useState(false);
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const alertQueue = useAlertQueue();
  const {
    activeTopicId,
    ambientTopic,
    commitments,
    constraintCount,
    dismissIdentityGuess,
    dismissSystemEvent,
    identityGuesses,
    livePartial,
    participants,
    pendingFinals,
    postProcessingMeetingId,
    setActiveTopicId,
    syncLatencyMetrics,
    systemEvents,
    topics,
    utterances,
    wsFinalMs,
    wsPartialMs,
  } = useMeetingLiveEvents({
    addAlert: alertQueue.addAlert,
    sessionId,
    streamingClient,
    userId,
    vadManager,
  });
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);

  const unidentifiedAlertedRef = useRef<Set<string>>(new Set());

  const teamCommitmentCount = useMemo(
    () =>
      commitments.filter((c) =>
        participants.some((p) => p.id === c.speakerId && p.type === "TEAM")
      ).length,
    [commitments, participants]
  );

  const externalCommitmentCount = useMemo(
    () =>
      commitments.filter((c) =>
        participants.some((p) => p.id === c.speakerId && p.type === "EXTERNAL")
      ).length,
    [commitments, participants]
  );

  const contradictionCount = useMemo(
    () => commitments.filter((c) => c.status === "CONTRADICTED").length,
    [commitments]
  );

  const clearScrollTarget = useCallback(() => {
    setScrollTargetId(null);
  }, []);

  const handleTopicSelect = useCallback(
    (topic: LiveTopic) => {
      setActiveTopicId(topic.id);
      const after = utterances.find((u) => u.timestamp >= topic.startedAt);
      if (after) {
        setScrollTargetId(after.id);
        return;
      }
      let fallback: LiveUtterance | undefined;
      for (let i = utterances.length - 1; i >= 0; i -= 1) {
        const u = utterances[i];
        if (u && u.timestamp < topic.startedAt) {
          fallback = u;
          break;
        }
      }
      if (fallback) {
        setScrollTargetId(fallback.id);
      }
    },
    [setActiveTopicId, utterances]
  );

  const handleEvidenceClick = useCallback((utteranceId: string) => {
    setScrollTargetId(utteranceId);
  }, []);

  const handleRoleChange = useCallback(
    (speakerId: string, role: "TEAM" | "EXTERNAL") => {
      streamingClient.changeParticipantRole(sessionId, speakerId, role);
    },
    [streamingClient, sessionId]
  );

  useEffect(() => {
    streamingClient.setIdentity(userId, role, displayName);
  }, [role, streamingClient, userId, displayName]);

  const leaving = useRef(false);
  const finished = useRef(false);
  const [closeRequested, setCloseRequested] = useState(false);
  const [endError, setEndError] = useState("");
  const [saveError, setSaveError] = useState(false);
  const [discardAllowed, setDiscardAllowed] = useState(false);
  const awaitingName = allowNameCustomization && configuredName === null;
  const route = useBlocker(
    useCallback(
      () => !(awaitingName || finished.current) && Boolean(sessionId),
      [awaitingName, sessionId]
    )
  );
  useEffect(() => {
    const win = getCurrentWindow();
    const unsubscribe = win.onCloseRequested((event) => {
      if (finished.current || awaitingName) {
        return;
      }
      event.preventDefault();
      setCloseRequested(true);
    });
    return () => {
      unsubscribe.then((off) => off()).catch(() => undefined);
    };
  }, [awaitingName]);

  const completeNavigation = useCallback(async () => {
    if (closeRequested) {
      await getCurrentWindow().close();
    } else if (route.state === "blocked") {
      route.proceed();
    } else {
      const id = postProcessingMeetingId ?? meetingId;
      navigate(id ? `/meeting-post/${id}` : "/home");
    }
  }, [closeRequested, route, navigate, postProcessingMeetingId, meetingId]);

  const leaveMeeting = useCallback(
    async (discard = false) => {
      if (leaving.current || finished.current) {
        return;
      }
      if (saveError) {
        setEndError(
          "Notes could not be saved. Copy them elsewhere and clear the notes field or retry saving before leaving."
        );
        return;
      }
      leaving.current = true;
      setIsBusy(true);
      setEndError("");
      try {
        await stopCapture();
        if (isHost) {
          if (!discard) {
            streamingClient.connect(sessionId);
            const complete = await streamingClient.drain();
            if (!complete) {
              setDiscardAllowed(true);
              setEndError(
                "Recording upload is incomplete. Retry before leaving or end with missing audio."
              );
              return;
            }
          }
          await api.post("/meeting-session/end", {
            sessionId,
            reason: "user_ended",
          });
        }
        finished.current = true;
        streamingClient.disconnect();
        await closeOverlayWindow().catch(() => undefined);
        await completeNavigation();
      } catch (error) {
        setEndError(error instanceof Error ? error.message : String(error));
        getCurrentWindow()
          .setFocus()
          .catch(() => undefined);
      } finally {
        leaving.current = false;
        setIsBusy(false);
      }
    },
    [
      saveError,
      sessionId,
      isHost,
      stopCapture,
      streamingClient,
      completeNavigation,
    ]
  );

  useEffect(() => {
    if (!sessionId) {
      return;
    }

    let isMounted = true;
    let unlisten: (() => void) | null = null;

    listen<{ sessionId: string }>("overlay:end-meeting", (evt) => {
      if (evt.payload.sessionId !== sessionId) {
        return;
      }
      leaveMeeting().catch(() => {
        /* meeting already ended */
      });
    }).then((fn) => {
      if (isMounted) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      isMounted = false;
      unlisten?.();
    };
  }, [sessionId, leaveMeeting]);

  useEffect(() => {
    if (!(sessionId && isHost)) {
      return;
    }

    const checkInterval = setInterval(() => {
      const now = Date.now();
      const elapsedMs = now - meetingStartedAtMs;

      if (elapsedMs < 10 * 60 * 1000) {
        return;
      }

      for (const p of participants) {
        const isUnidentified =
          p.type === "EXTERNAL" &&
          (p.confidence ?? 0) < 0.8 &&
          UNIDENTIFIED_SPEAKER_REGEX.test(p.name);

        if (isUnidentified && !unidentifiedAlertedRef.current.has(p.id)) {
          unidentifiedAlertedRef.current.add(p.id);
          alertQueue.addAlert({
            id: `unidentified-speaker-${p.id}`,
            category: "unidentified_speaker",
            severity: "medium",
            title: "Identify Speaker",
            message: `${p.name} hasn't been identified. Click to assign an identity from your client roster.`,
            speakerName: p.name,
            speakerType: "EXTERNAL",
            routing: "personal",
            isShared: false,
            timestamp: Date.now(),
            confidence: 1.0,
            triggerTier: 1,
          });
        }
      }
    }, 30_000);

    return () => clearInterval(checkInterval);
  }, [
    sessionId,
    meetingStartedAtMs,
    participants,
    isHost,
    alertQueue.addAlert,
  ]);

  useOverlaySnapshot(sessionId, () => ({
    sessionId,
    participants,
    topic: ambientTopic,
    commitmentIds: commitments.map((c) => c.id),
    constraintCount,
    alerts: alertQueue.visibleAlerts,
  }));
  const openOverlay = useMeetingConnection({
    allowNameCustomization,
    clientDisplayName,
    configuredName,
    meetingDisplayTitle,
    meetingStartedAtMs,
    onMetricsSync: syncLatencyMetrics,
    role,
    sessionId,
    setWarning,
    startCapture,
    stopCapture,
    streamingClient,
    syncFrameMetrics,
    userId,
  });

  async function handleToggleNameCustomization() {
    const next = !allowNameCustomization;
    try {
      await api.post(`/meeting-session/${sessionId}/config`, {
        allowNameCustomization: next,
      });
      setAllowNameCustomization(next);
    } catch (error) {
      setWarning(
        error instanceof Error
          ? error.message
          : "Failed to update name customization setting"
      );
    }
  }

  function handleNameConfirm(name: string) {
    setConfiguredName(name);
  }

  function handleNameSkip() {
    setConfiguredName(accountName);
  }

  if (allowNameCustomization && configuredName === null) {
    return (
      <NameConfigModal
        defaultName={accountName}
        onCancel={() => navigate(-1)}
        onConfirm={handleNameConfirm}
        onSkip={handleNameSkip}
      />
    );
  }

  return (
    <main className="fixed inset-x-0 top-9 bottom-0 z-10 flex flex-col overflow-hidden bg-bg">
      <MeetingHeader
        alertsMuted={alertsMuted}
        allowNameCustomization={allowNameCustomization}
        clientName={clientDisplayName}
        isEndingBusy={isBusy}
        isHost={isHost}
        isStreamActive={isStreamActive}
        meetingTitle={meetingDisplayTitle}
        onEndMeeting={() => {
          leaveMeeting().catch(() => {
            // handled via warning state
          });
        }}
        onMuteAlertsToggle={() => setAlertsMuted((previous) => !previous)}
        onToggleNameCustomization={handleToggleNameCustomization}
        startedAtMs={meetingStartedAtMs}
      />

      {endError || closeRequested || route.state === "blocked" ? (
        <div
          className={cx(
            warningBannerClass,
            "flex flex-wrap items-center gap-3"
          )}
          role="alert"
        >
          <span>
            {endError ||
              (isHost
                ? "End the meeting before leaving?"
                : "Leave this meeting?")}
          </span>
          <button
            className={buttonClass()}
            disabled={isBusy}
            onClick={() => leaveMeeting()}
            type="button"
          >
            {endError ? "Retry" : "Finish and leave"}
          </button>
          {discardAllowed && endError ? (
            <button
              className={buttonClass()}
              disabled={isBusy}
              onClick={() => leaveMeeting(true)}
              type="button"
            >
              End with missing audio
            </button>
          ) : null}
          {endError ? null : (
            <button
              disabled={isBusy}
              onClick={() => {
                if (route.state === "blocked") {
                  route.reset();
                }
                setCloseRequested(false);
              }}
              type="button"
            >
              Stay
            </button>
          )}
        </div>
      ) : null}

      <div className="flex justify-end px-3">
        <button
          className="text-fg-muted text-xs underline"
          onClick={openOverlay}
          type="button"
        >
          Show meeting overlay
        </button>
      </div>
      {status?.error ? (
        <div className={warningBannerClass} role="alert">
          {status.error}
        </div>
      ) : null}
      {warning ? (
        <div
          aria-live="polite"
          className={cx(warningBannerClass, "rounded-none border-x-0")}
        >
          {warning}
        </div>
      ) : null}

      {systemEvents.length > 0 ? (
        <div aria-live="assertive">
          {systemEvents.map((event) => (
            <div
              className={getSystemEventBannerClass(event.severity)}
              key={event.eventId}
            >
              <span>
                <span className="font-semibold">
                  [{getSystemEventSourceLabel(event.source)}]
                </span>{" "}
                {event.message}
              </span>
              {event.severity === "error" ? null : (
                <button
                  aria-label="Dismiss"
                  className="ml-2 shrink-0 text-xs opacity-60 hover:opacity-100"
                  onClick={() => dismissSystemEvent(event.eventId)}
                  type="button"
                >
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
      ) : null}

      <AmbientStatusBar
        constraintCount={constraintCount}
        contradictionCount={contradictionCount}
        currentTopic={ambientTopic}
        externalCommitmentCount={externalCommitmentCount}
        isStreamActive={isStreamActive}
        participants={participants}
        teamCommitmentCount={teamCommitmentCount}
      />

      <TopicsTimeline
        activeTopicId={activeTopicId}
        meetingStartedAtMs={meetingStartedAtMs}
        onSelectTopic={handleTopicSelect}
        topics={topics}
      />

      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        <TranscriptStream
          alertHistory={alertQueue.alertHistory}
          livePartial={livePartial}
          meetingStartedAtMs={meetingStartedAtMs}
          onConsumedScrollTarget={clearScrollTarget}
          pendingFinals={pendingFinals}
          scrollTargetId={scrollTargetId}
          utterances={utterances}
        />

        {!alertsMuted && alertQueue.visibleAlerts.length > 0 && (
          <div className="absolute top-4 left-1/2 z-50 flex w-80 max-w-full -translate-x-1/2 flex-col gap-2 px-4 md:left-4 md:translate-x-0">
            {alertQueue.visibleAlerts.map((alert) => (
              <AlertCard
                alert={alert}
                expandedId={expandedAlertId}
                key={alert.id}
                onDismiss={() => alertQueue.dismissAlert(alert.id)}
                onToggleExpand={(id) =>
                  setExpandedAlertId((prev) => (prev === id ? null : id))
                }
              />
            ))}
          </div>
        )}

        {identityGuesses.length > 0 && (
          <div className="absolute top-4 right-4 z-50 flex w-80 max-w-full flex-col gap-2">
            {identityGuesses.map((guess) => (
              <div
                className="flex flex-col gap-2 rounded-lg border border-border bg-bg p-3 shadow-md"
                key={guess.id}
              >
                <p className="text-fg text-sm">
                  Map Speaker {guess.index} to Client Member{" "}
                  {members.find((m) => m.id === guess.memberId)?.name ??
                    guess.memberId}
                  ?
                </p>
                {cardErrors[guess.id] && (
                  <p className="text-danger-fg text-xs">
                    {cardErrors[guess.id]}
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    className="rounded bg-bg-subtle px-2 py-1 text-fg text-xs hover:bg-bg-hover"
                    onClick={() => {
                      dismissIdentityGuess(guess.id);
                      if (cardErrors[guess.id]) {
                        setCardErrors((prev) => {
                          const next = { ...prev };
                          delete next[guess.id];
                          return next;
                        });
                      }
                    }}
                    type="button"
                  >
                    Dismiss
                  </button>
                  <button
                    className="rounded bg-accent px-2 py-1 text-on-accent text-xs hover:bg-accent-hover disabled:opacity-50"
                    disabled={!meetingId}
                    onClick={async () => {
                      if (!meetingId) {
                        return;
                      }
                      try {
                        await confirmSpeakerMapping.mutateAsync({
                          meetingId,
                          deepgramIndex: guess.index,
                          clientMemberId: guess.memberId,
                        });
                        dismissIdentityGuess(guess.id);
                        if (cardErrors[guess.id]) {
                          setCardErrors((prev) => {
                            const next = { ...prev };
                            delete next[guess.id];
                            return next;
                          });
                        }
                      } catch (err) {
                        console.error("Failed to map speaker:", err);
                        const msg =
                          err instanceof Error ? err.message : String(err);
                        setCardErrors((prev) => ({
                          ...prev,
                          [guess.id]: `Failed to confirm speaker mapping: ${msg}`,
                        }));
                      }
                    }}
                    type="button"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {meetingId && session.user && (
          <MeetingSidebar
            clientId={meetingData?.clientId}
            commitments={commitments}
            key={meetingId}
            meetingId={meetingId}
            meetingStartedAtMs={meetingStartedAtMs}
            onChangeRole={handleRoleChange}
            onEvidenceClick={handleEvidenceClick}
            onSaveError={setSaveError}
            participants={participants}
            pendingAgenda={state.pendingAgenda}
            sessionId={sessionId}
            userId={userId}
          />
        )}
      </div>

      {isHost ? (
        <details className="shrink-0 border-border border-t bg-bg-subtle">
          <summary className="cursor-pointer select-none px-4 py-2 font-medium text-[11px] text-fg-muted">
            Audio diagnostics &amp; controls
          </summary>
          <div className="border-border-subtle border-t px-4 py-3">
            <section className={panelClass}>
              <p className="mt-0 mb-2 font-medium text-fg-muted text-xs">
                Role: <strong className="text-fg">{role}</strong>
              </p>
              <p className="mt-0 mb-3 font-medium text-fg-muted text-xs">
                Session ID:{" "}
                <code className={codeClass}>{sessionId || "—"}</code>
              </p>

              <div className={controlRowClass}>
                <button
                  className={buttonClass()}
                  disabled={status?.active || isBusy}
                  onClick={() => {
                    startCapture().catch(() => {
                      // noop
                    });
                  }}
                  type="button"
                >
                  Start capture
                </button>
                <button
                  className={buttonClass()}
                  disabled={!status?.active || isBusy}
                  onClick={() => {
                    stopCapture().catch(() => {
                      // noop
                    });
                  }}
                  type="button"
                >
                  Stop capture
                </button>
                <button
                  className={buttonClass()}
                  disabled={refreshingDevices || isBusy}
                  onClick={refreshDevices}
                  type="button"
                >
                  {refreshingDevices ? "Checking devices…" : "Refresh devices"}
                </button>
              </div>

              {devices.length ||
              micDeviceId ||
              outputs.length ||
              (navigator.platform.startsWith("Win") && sysDeviceId) ? (
                <div className={cx(controlRowClass, "mt-4")}>
                  <label className={labelClass} htmlFor="meeting-mic-device">
                    Microphone:
                    <Dropdown
                      className={cx(selectClass, "ml-2 w-auto")}
                      disabled={status?.active || isBusy}
                      id="meeting-mic-device"
                      onValueChange={setMicDeviceId}
                      options={[
                        { value: "", label: "OS default" },
                        ...(micDeviceId &&
                        !devices.some((device) => device.id === micDeviceId)
                          ? [
                              {
                                value: micDeviceId,
                                label: "Selected microphone unavailable",
                                disabled: true,
                              },
                            ]
                          : []),
                        ...devices.map((device) => ({
                          value: device.id,
                          label: device.name,
                        })),
                      ]}
                      value={micDeviceId || ""}
                    />
                  </label>
                  {navigator.platform.startsWith("Win") ? (
                    <label
                      className={labelClass}
                      htmlFor="meeting-output-device"
                    >
                      System audio
                      <Dropdown
                        className={cx(selectClass, "ml-2 w-auto")}
                        disabled={status?.active || isBusy}
                        id="meeting-output-device"
                        onValueChange={setSysDeviceId}
                        options={[
                          {
                            value: "",
                            label: [
                              "Default output",
                              outputs.find((device) => device.is_default)?.name,
                            ]
                              .filter(Boolean)
                              .join(" · "),
                          },
                          ...(sysDeviceId &&
                          !outputs.some((device) => device.id === sysDeviceId)
                            ? [
                                {
                                  value: sysDeviceId,
                                  label: "Selected output unavailable",
                                  disabled: true,
                                },
                              ]
                            : []),
                          ...outputs.map((device) => ({
                            value: device.id,
                            label: device.name,
                          })),
                        ]}
                        value={sysDeviceId}
                      />
                    </label>
                  ) : (
                    <span className={labelClass}>
                      {state.output
                        ? `System audio limited to ${state.output.name}`
                        : "System capture can include sound from other apps."}
                    </span>
                  )}
                </div>
              ) : null}
            </section>

            <section className={cx(panelClass, statsGridClass, "mt-3")}>
              <div>
                <h3 className="mt-0 font-medium text-fg text-sm">
                  Capture status
                </h3>
                <pre className={preClass}>
                  {JSON.stringify(status, null, 2)}
                </pre>
              </div>
              <div>
                <h3 className="mt-0 font-medium text-fg text-sm">
                  Streaming metrics
                </h3>
                <p className="text-xs">
                  Frames received from Rust: {framesReceived}
                </p>
                <p className="text-xs">
                  Frames sent (including retries): {upload.framesSent}
                </p>
                <p className="text-xs">
                  Frames missing or dropped: {upload.framesDropped}
                </p>
                <p className="text-xs">
                  Queued: {upload.pending} · Awaiting confirmation:{" "}
                  {upload.unconfirmed}
                </p>
                <p className="text-xs">
                  Next sequence acknowledged (mic / system):{" "}
                  {upload.confirmed.join(" / ")}
                </p>
                <p className="text-xs">
                  Reconnect attempts since stable connection:{" "}
                  {upload.reconnectAttempts}
                </p>
                <p className="text-xs">
                  Last frame timestamp: {lastTs || "none"}
                </p>
                {import.meta.env.DEV ? (
                  <>
                    <p className="text-xs">
                      WS recv → render (partial, avg ms):{" "}
                      {wsPartialMs === null ? "—" : wsPartialMs.toFixed(1)}
                    </p>
                    <p className="text-xs">
                      WS recv → render (final, avg ms):{" "}
                      {wsFinalMs === null ? "—" : wsFinalMs.toFixed(1)}
                    </p>
                  </>
                ) : null}
              </div>
            </section>
          </div>
        </details>
      ) : null}
    </main>
  );
}
