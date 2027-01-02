import { emitTo, listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mapBackendAlertToMeetingAlert } from "../alerts/mapper";
import type { MeetingAlert } from "../alerts/types";
import { useAlertQueue } from "../alerts/use-alert-queue";
import { mapSpeakerToParticipant } from "../live/mappers";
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
  const [identityGuesses, setIdentityGuesses] = useState<
    Array<{ id: string; index: string; memberId: string }>
  >([]);
  const [autoExpiryEnabled, setAutoExpiryEnabled] = useState(true);
  const [captureActive, setCaptureActive] = useState(false);

  const alertQueue = useAlertQueue(Number.POSITIVE_INFINITY, true, true);

  const visibleAlerts = useMemo(() => {
    if (alertsMuted) {
      return [];
    }
    return alertQueue.visibleAlerts.slice(0, 2).reverse();
  }, [alertQueue.visibleAlerts, alertsMuted]);

  const connectedTeammates = useMemo(
    () =>
      participants
        .filter((p) => p.type === "TEAM" && !p.isSelf)
        .map(participantToTeammate),
    [participants]
  );

  const [dismissed, setDismissed] = useState<MeetingAlert[]>([]);
  const currentQueue = useRef(alertQueue);
  currentQueue.current = alertQueue;
  const clearAlerts = useCallback(() => {
    const queue = currentQueue.current;
    const recent = queue.visibleAlerts
      .filter((alert) => !queue.exitingIds.has(alert.id))
      .reverse();
    setDismissed((previous) => [...recent, ...previous]);
    setExpandedAlertId(null);
    queue.clearAll();
  }, []);
  const dismissAlert = useCallback(
    (id: string) => {
      const item = alertQueue.visibleAlerts.find((alert) => alert.id === id);
      if (item && !alertQueue.exitingIds.has(id)) {
        setDismissed((previous) => [
          item,
          ...previous.filter((alert) => alert.id !== id),
        ]);
      }
      alertQueue.dismissAlert(id);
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
      const alert = mapBackendAlertToMeetingAlert(payload);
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

    function handleUtterance(
      payload: Record<string, unknown> | undefined
    ): void {
      if (!payload) {
        return;
      }
      const raw = payload as { speaker?: Record<string, unknown> };
      if (!raw.speaker) {
        return;
      }
      const participant = mapSpeakerToParticipant(
        raw.speaker as unknown as Parameters<typeof mapSpeakerToParticipant>[0],
        params.userId
      );
      setCurrentSpeaker({ name: participant.name, type: participant.type });
      setParticipants((prev) => {
        if (prev.some((p) => p.id === participant.id)) {
          return prev;
        }
        return [...prev, participant];
      });
    }

    function handleParticipantEvent(
      payload: Record<string, unknown> | undefined
    ): void {
      if (!payload) {
        return;
      }
      const data = payload as Record<string, unknown>;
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
      if (!payload) {
        return;
      }
      const id =
        typeof payload.id === "string" ? payload.id : Date.now().toString();
      const index = typeof payload.index === "string" ? payload.index : null;
      const memberId =
        typeof payload.memberId === "string" ? payload.memberId : null;
      if (index && memberId) {
        setIdentityGuesses((prev) => [...prev, { id, index, memberId }]);
      }
    }

    const unlisten = listen<{
      type: string;
      payload?: Record<string, unknown>;
    }>("overlay-data", (event) => {
      const { type, payload } = event.payload;
      if (!type) {
        return;
      }

      switch (type) {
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
  }, [params.userId, params.sessionId, clearAlerts]);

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
    pendingCount: Math.max(0, alertQueue.visibleAlerts.length - 2),
    exitingIds: alertQueue.exitingIds,
    identityGuesses,
    setIdentityGuesses,
    autoExpiryEnabled,
    setAutoExpiryEnabled,
  };
}
