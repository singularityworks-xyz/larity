import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mapBackendAlertToMeetingAlert } from "../alerts/mapper";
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
import type { OverlaySpeaker, OverlayTeammate } from "./types";

const WHITESPACE_RE = /\s+/;

function parseOverlayParams() {
  const params = new URLSearchParams(window.location.search);
  return {
    sessionId: params.get("sessionId") ?? "",
    clientName: params.get("clientName") ?? "Client",
    meetingTitle: params.get("meetingTitle") ?? "Live meeting",
    startedAtMs: (() => {
      const raw = Number.parseInt(params.get("startedAt") ?? "", 10);
      return Number.isFinite(raw) ? raw : Date.now();
    })(),
    userId: params.get("userId") ?? "overlay-viewer",
    role: params.get("role") ?? "participant",
  };
}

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

export function useOverlayData() {
  const params = useMemo(() => parseOverlayParams(), []);

  const [currentTopic, setCurrentTopic] = useState<string | null>(null);
  const [currentSpeaker, setCurrentSpeaker] = useState<OverlaySpeaker | null>(
    null
  );
  const [participants, setParticipants] = useState<LiveParticipant[]>([]);
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);
  const [constraintCount, setConstraintCount] = useState(0);
  const [commitmentCount, setCommitmentCount] = useState(0);
  const [isMicActive, setIsMicActive] = useState(false);
  const [alertsMuted, setAlertsMuted] = useState(false);
  const [identityGuesses, setIdentityGuesses] = useState<IdentityGuess[]>([]);
  const [autoExpiryEnabled, setAutoExpiryEnabled] = useState(true);

  const alertQueue = useAlertQueue({
    sessionId: params.sessionId,
    userId: params.userId,
    chronological: true,
    disableExpiry: !autoExpiryEnabled || alertsMuted,
  });

  const visibleAlerts = useMemo(() => {
    if (alertsMuted) {
      return [];
    }
    return alertQueue.visibleAlerts;
  }, [alertQueue.visibleAlerts, alertsMuted]);

  const connectedTeammates = useMemo(
    () =>
      participants
        .filter((p) => p.type === "TEAM" && !p.isSelf)
        .map(participantToTeammate),
    [participants]
  );

  const dismissAlert = useCallback(
    (id: string) => {
      alertQueue.dismissAlert(id);
      setExpandedAlertId(null);
    },
    [alertQueue]
  );

  const retractRef = useRef(alertQueue.retractAlert);
  retractRef.current = alertQueue.retractAlert;
  const addAlertRef = useRef(alertQueue.addAlert);
  addAlertRef.current = alertQueue.addAlert;

  const seenCommitmentIdsRef = useRef(new Set<string>());

  useEffect(() => {
    function handleRetraction(payload?: Record<string, unknown>) {
      if (
        typeof payload?.id === "string" &&
        payload.sessionId === params.sessionId
      ) {
        retractRef.current(payload.id);
      }
    }
    function handleAlert(payload: Record<string, unknown> | undefined): void {
      if (!payload) {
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

    function handleParticipantEvent(data: Record<string, unknown> | undefined) {
      if (!data) {
        return;
      }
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
    }>("overlay-data", (event) => {
      const { type, payload } = event.payload;
      if (!type) {
        return;
      }

      switch (type) {
        case "alert_retracted":
          handleRetraction(payload);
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

    return () => {
      unlisten.then((f) => f());
    };
  }, [params]);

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
    setAlertsMuted,
    setExpandedAlertId,
    startedAtMs: params.startedAtMs,
    alertsMuted,
    visibleAlerts,
    groupSize: alertsMuted ? 0 : alertQueue.groupSize,
    expanded: alertQueue.expanded,
    toggleGroup: alertQueue.toggleGroup,
    identityGuesses,
    setIdentityGuesses,
    autoExpiryEnabled,
    setAutoExpiryEnabled,
  };
}
