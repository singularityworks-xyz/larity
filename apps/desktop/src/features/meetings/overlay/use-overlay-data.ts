import { emitTo, listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mapBackendAlertToMeetingAlert } from "../alerts/mapper";
import type { MeetingAlert } from "../alerts/types";
import { useAlertQueue } from "../alerts/use-alert-queue";
import { mapSpeakerToParticipant } from "../live/mappers";
import {
  addSuggestion,
  type IdentityGuess,
  readRoleChange,
  readSuggestion,
  updateSpeakerRoster,
  withoutConfirmed,
} from "../live/speaker-display";
import type { LiveParticipant } from "../live/types";
import type { OverlaySnapshot } from "./snapshot";
import type { OverlaySpeaker, OverlayTeammate } from "./types";
import type { PillControls } from "./use-pill-controls";
import type { OverlayWindowParams } from "./window";

const WHITESPACE_RE = /\s+/;

function extractStringField(
  data: Record<string, unknown>,
  ...keys: string[]
): string | null {
  for (const key of keys) {
    if (typeof data[key] === "string") {
      return data[key] as string;
    }
  }
  return null;
}

function participantToTeammate(p: LiveParticipant): OverlayTeammate {
  const initials = p.name
    .split(WHITESPACE_RE)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return { id: p.id, name: p.name, initials: initials || "?" };
}

export function useOverlayData(params: OverlayWindowParams) {
  const [currentTopic, setCurrentTopic] = useState<string | null>(null);
  const [currentSpeaker, setCurrentSpeaker] = useState<OverlaySpeaker | null>(
    null
  );
  const [participants, setParticipants] = useState<LiveParticipant[]>([]);
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);
  const [constraintCount, setConstraintCount] = useState(0);
  const [commitmentCount, setCommitmentCount] = useState(0);
  const [isMicActive, setIsMicActive] = useState(false);
  const [controls, setControls] = useState<PillControls>({
    sessionId: params.sessionId,
    isHost: params.role === "host",
    hidden: false,
    micOff: false,
    alertsMuted: false,
    busy: false,
    confirming: false,
  });
  const alertsMuted = controls.alertsMuted;
  const [identityGuesses, setIdentityGuesses] = useState<IdentityGuess[]>([]);
  const [autoExpiryEnabled, setAutoExpiryEnabled] = useState(true);
  const [captureActive, setCaptureActive] = useState(false);

  const alertQueue = useAlertQueue({
    sessionId: params.sessionId,
    userId: params.userId,
    chronological: true,
    disableExpiry: true,
  });

  const visibleAlerts = useMemo(() => {
    if (alertsMuted) {
      return [];
    }
    return alertQueue.expanded
      ? alertQueue.visibleAlerts
      : alertQueue.visibleAlerts.slice(0, 2).reverse();
  }, [alertQueue.visibleAlerts, alertQueue.expanded, alertsMuted]);

  const connectedTeammates = useMemo(
    () =>
      participants
        .filter((p) => p.type === "TEAM" && !p.isSelf)
        .map(participantToTeammate),
    [participants]
  );

  const [exitingIds, setExitingIds] = useState(() => new Set<string>());
  const exitTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = exitTimers.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
    };
  }, []);
  const [dismissed, setDismissed] = useState<MeetingAlert[]>([]);
  const currentQueue = useRef(alertQueue);
  currentQueue.current = alertQueue;
  const clearAlerts = useCallback(() => {
    const queue = currentQueue.current;
    const recent = [...queue.visibleAlerts].reverse();
    setDismissed((previous) => [
      ...recent,
      ...previous.filter(
        (alert) => !recent.some((item) => item.id === alert.id)
      ),
    ]);
    setExpandedAlertId(null);
    queue.clearAll();
  }, []);
  const dismissAlert = useCallback(
    (id: string) => {
      const item = alertQueue.visibleAlerts.find((alert) => alert.id === id);
      if (!item || exitTimers.current.has(id)) {
        return;
      }
      setDismissed((previous) => [
        item,
        ...previous.filter((alert) => alert.id !== id),
      ]);
      setExitingIds((previous) => new Set(previous).add(id));
      exitTimers.current.set(
        id,
        setTimeout(() => {
          exitTimers.current.delete(id);
          currentQueue.current.dismissAlert(id);
          setExitingIds(
            (previous) => new Set([...previous].filter((item) => item !== id))
          );
        }, 220)
      );
      setExpandedAlertId((current) => (current === id ? null : current));
    },
    [alertQueue]
  );

  const hiddenRef = useRef(false);

  const addAlertRef = useRef(alertQueue.addAlert);
  addAlertRef.current = alertQueue.addAlert;

  const seenCommitmentIdsRef = useRef(new Set<string>());

  useEffect(() => {
    function handleAlert(payload: Record<string, unknown> | undefined): void {
      if (!payload || hiddenRef.current) {
        return;
      }
      const alert = mapBackendAlertToMeetingAlert(payload, params);
      if (alert) {
        addAlertRef.current(alert);
      }
    }

    function handleTopic(payload: Record<string, unknown> | undefined): void {
      if (!payload) {
        return;
      }
      const label = extractStringField(payload, "label");
      if (label) {
        setCurrentTopic(label);
      }
      const delta = payload.constraintsMentioned;
      if (typeof delta === "number") {
        setConstraintCount(delta);
      }
    }

    let currentTurnId: string | undefined;
    let currentVoice: string | undefined;
    function handleUtterance(
      payload: Record<string, unknown> | undefined
    ): void {
      if (!payload) {
        return;
      }
      const raw = payload as { speaker?: Record<string, unknown> };
      if (payload.sessionId !== params.sessionId || !raw.speaker) {
        return;
      }
      const participant = mapSpeakerToParticipant(
        raw.speaker as unknown as Parameters<typeof mapSpeakerToParticipant>[0],
        params.userId
      );
      setIdentityGuesses((prev) => withoutConfirmed(prev, participant));
      const turnId = extractStringField(payload, "utteranceId") ?? undefined;
      if (!(payload.revised && currentTurnId) || turnId === currentTurnId) {
        setCurrentSpeaker({ name: participant.name, type: participant.type });
        currentTurnId = turnId;
        currentVoice = participant.id;
      }
      setParticipants((prev) => updateSpeakerRoster(prev, participant));
    }

    function handleRoleChange(data: Record<string, unknown>) {
      const change = readRoleChange(data, params.sessionId, params.userId);
      if (!change) {
        return;
      }
      setParticipants(change.roster);
      setIdentityGuesses(change.guesses);
      if (currentVoice !== change.previousId) {
        return;
      }
      const unique =
        change.participants.length === 1 ? change.participants[0] : undefined;
      currentVoice = unique?.id;
      setCurrentSpeaker(
        unique ? { name: unique.name, type: unique.type } : null
      );
    }

    function handleParticipantEvent(
      payload: Record<string, unknown> | undefined
    ): void {
      if (!payload) {
        return;
      }
      const data = payload as Record<string, unknown>;
      if (data.type === "participant_role_changed") {
        handleRoleChange(data);
        return;
      }
      if (
        data.type === "participant_list" &&
        Array.isArray(data.participants)
      ) {
        const mapped = (data.participants as Record<string, unknown>[]).map(
          (raw) =>
            mapSpeakerToParticipant(
              raw as unknown as Parameters<typeof mapSpeakerToParticipant>[0],
              params.userId
            )
        );
        setParticipants(mapped);
      }
    }

    function handleSpeakerGuess(
      payload: Record<string, unknown> | undefined
    ): void {
      const guess = readSuggestion(payload, params.sessionId);
      if (guess) {
        setIdentityGuesses((previous) => addSuggestion(previous, guess));
      }
    }

    const unlisten = listen<{
      type: string;
      payload?: Record<string, unknown>;
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Explicit dispatch for the overlay wire protocol.
    }>("overlay-data", (event) => {
      const { type, payload } = event.payload;
      if (!type) {
        return;
      }

      switch (type) {
        case "alert_retracted":
          if (
            typeof payload?.id === "string" &&
            payload.sessionId === params.sessionId
          ) {
            currentQueue.current.retractAlert(payload.id);
            setDismissed((previous) =>
              previous.filter((alert) => alert.id !== payload.id)
            );
          }
          break;
        case "alert":
          handleAlert(payload);
          break;
        case "topic":
          handleTopic(payload);
          break;
        case "utterance":
          handleUtterance(payload);
          break;
        case "ledger": {
          const commitmentId =
            payload &&
            typeof (payload as Record<string, unknown>).commitmentId ===
              "string"
              ? ((payload as Record<string, unknown>).commitmentId as string)
              : null;
          if (commitmentId && seenCommitmentIdsRef.current.has(commitmentId)) {
            break;
          }
          if (commitmentId) {
            seenCommitmentIdsRef.current.add(commitmentId);
          }
          setCommitmentCount((prev) => prev + 1);
          break;
        }
        case "speaker_role_changed":
          if (payload) {
            handleRoleChange(payload);
          }
          break;
        case "participant_event":
          handleParticipantEvent(payload);
          break;
        case "speaker_identity_guessed":
          handleSpeakerGuess(payload);
          break;
        default:
          break;
      }
    });

    let mounted = true;
    const controlListener = listen<PillControls>(
      "island:controls",
      ({ payload }) => {
        if (payload.sessionId === params.sessionId) {
          if (payload.hidden && !hiddenRef.current) {
            clearAlerts();
            setExpandedAlertId(null);
          }
          hiddenRef.current = payload.hidden;
          setControls(payload);
        }
      }
    );
    const capture = listen<boolean>("island:capture", (e) =>
      setCaptureActive(e.payload)
    );
    const snapshot = listen<OverlaySnapshot>(
      "overlay:snapshot",
      ({ payload }) => {
        if (!mounted || payload.sessionId !== params.sessionId) {
          return;
        }
        setCaptureActive(payload.captureActive);
        setParticipants(payload.participants);
        if (payload.dismissed) {
          const history = payload.dismissed;
          setDismissed((previous) => (previous.length ? previous : history));
        }
        setConstraintCount(payload.constraintCount);
        setCurrentTopic(payload.topic);
        for (const id of payload.commitmentIds) {
          seenCommitmentIdsRef.current.add(id);
        }
        setCommitmentCount(seenCommitmentIdsRef.current.size);
        if (hiddenRef.current) {
          return;
        }
        for (const alert of payload.alerts) {
          addAlertRef.current(alert);
        }
      }
    );
    Promise.all([unlisten, snapshot, capture, controlListener])
      .then(() => {
        if (mounted) {
          return emitTo("main", "overlay:ready", params.sessionId);
        }
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
      for (const pending of [unlisten, snapshot, capture, controlListener]) {
        pending.then((f) => f()).catch(() => undefined);
      }
    };
  }, [params, clearAlerts]);

  useEffect(() => {
    let cancelled = false;
    const cleanups: Array<() => void> = [];

    async function attach() {
      const uStart = await listen("vad-speech-start", () => {
        if (!cancelled) {
          setIsMicActive(true);
        }
      });
      if (cancelled) {
        uStart();
        return;
      }
      cleanups.push(uStart);

      const uEnd = await listen("vad-speech-end", () => {
        if (!cancelled) {
          setIsMicActive(false);
        }
      });
      if (cancelled) {
        uEnd();
        return;
      }
      cleanups.push(uEnd);
    }
    attach();

    return () => {
      cancelled = true;
      for (const fn of cleanups) {
        fn();
      }
    };
  }, []);

  const displaySpeaker = useMemo(() => {
    if (isMicActive) {
      return {
        name: params.clientName,
        type: "TEAM",
      } as OverlaySpeaker;
    }
    return currentSpeaker;
  }, [isMicActive, currentSpeaker, params.clientName]);

  return {
    controls,
    clientName: params.clientName,
    commitmentCount,
    connectedTeammates,
    constraintCount,
    currentSpeaker: displaySpeaker,
    currentTopic,
    dismissAlert,
    expandedAlertId,
    isMicActive,
    meetingTitle: params.meetingTitle,
    role: params.role,
    sessionId: params.sessionId,

    setExpandedAlertId,
    startedAtMs: params.startedAt,
    alertsMuted,
    visibleAlerts,
    captureActive,
    clearAlerts,
    dismissed,
    pendingCount:
      alertQueue.pendingCount ||
      Math.max(0, alertQueue.visibleAlerts.length - 2),
    expandable: alertQueue.groupSize > 1,
    groupExpanded: alertQueue.expanded,
    toggleGroup: alertQueue.toggleGroup,
    exitingIds,
    identityGuesses,
    setIdentityGuesses,
    autoExpiryEnabled,
    setAutoExpiryEnabled,
  };
}
