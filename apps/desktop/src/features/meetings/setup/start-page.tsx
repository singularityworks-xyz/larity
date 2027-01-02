import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CalendarDays, Video } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { getInitials } from "../../../components/avatar";
import { ApiError, api } from "../../../lib/api";
import { defaultAppearance, readAppearance } from "../../auth/appearance";
import { useAuthSession } from "../../auth/use-session";
import { ClientPicker } from "../../clients/components/client-picker";
import { useClient } from "../../clients/use-client";
import { useClientMembers } from "../../clients/use-client-members";
import { useClients } from "../../clients/use-clients";
import { workspaceThemeStyle } from "../../home/workspace-theme";
import type { AgendaItem } from "../types";
import type { SessionStatus } from "../use-meeting-session-status";
import { ExpectedParticipantsPicker } from "./components/expected-participants-picker";
import {
  CustomDatePicker,
  CustomTimePicker,
} from "./components/schedule-pickers";
import {
  localDate as formatDateString,
  localToIso,
  nextHour,
} from "./local-schedule";
import { type AudioChoices, MeetingAudio } from "./meeting-audio";
import {
  agendaDraftKey,
  MEETING_DRAFT_GC_TIME,
  type MeetingFormDraft,
  matchingSetupDraft,
  meetingFormDraftKey,
  type SetupDraft,
  setupDraftKey,
} from "./meeting-draft";
import { useCreateMeetingParticipant } from "./use-create-meeting-participant";
import { useScheduleMeeting } from "./use-schedule-meeting";
import { useStartMeeting } from "./use-start-meeting";
import "../../home/workspace-appearance.css";
import "./meeting-setup.css";

type ScheduleMode = "now" | "schedule";

function previewStartClient(
  clientId: string,
  scheduled: boolean,
  clients: ReturnType<typeof useClients>["data"]
) {
  if (import.meta.env.VITE_UI_PREVIEW && !scheduled && !clientId) {
    return clients?.[0];
  }
}

function scheduledIsoFromForm(
  scheduleMode: ScheduleMode,
  scheduledAtLocal: string
): string | undefined {
  if (scheduleMode !== "schedule") {
    return;
  }
  const trimmed = scheduledAtLocal.trim();
  return trimmed ? localToIso(trimmed) : undefined;
}

function meetingSummary(
  scheduledAtLocal: string,
  scheduled: boolean,
  name?: string
) {
  const start = new Date(scheduledAtLocal);
  let summary = name ? `Start now with ${name}` : "Choose a client to start";
  if (scheduled) {
    summary = start.toLocaleString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return summary;
}

async function resumeSetupDraft(draft: SetupDraft | undefined) {
  if (!draft) {
    return;
  }
  const { sessionId } = draft.session;
  try {
    const { status } = await api.get<SessionStatus>(
      `/meeting-session/${sessionId}/status`
    );
    return status !== "ending" && status !== "ended" ? draft : undefined;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return;
    }
    throw error;
  }
}

function initialSetupFields(
  draft: SetupDraft | undefined,
  clientId: string | null
) {
  return {
    audio: draft?.audio ?? { inputId: "", microphone: true, systemAudio: true },
    clientId: draft?.selectedClientId ?? clientId ?? "",
    title: draft?.details.title ?? "",
    description: draft?.details.description ?? "",
  };
}

export function StartMeetingPage() {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { key: setupLocationKey } = useLocation();
  const draftKey = setupDraftKey(setupLocationKey);
  const { data: draft } = useQuery<SetupDraft>({
    queryKey: draftKey,
    queryFn: skipToken,
    gcTime: MEETING_DRAFT_GC_TIME,
  });
  const [searchParams] = useSearchParams();
  const formKey = meetingFormDraftKey(setupLocationKey);
  const restored = cache.getQueryData<MeetingFormDraft>(formKey);
  const fields =
    restored ?? initialSetupFields(draft, searchParams.get("clientId"));
  const { user } = useAuthSession();
  const canCreateClient = user?.role === "OWNER" || user?.role === "ADMIN";
  const [audio, setAudio] = useState<AudioChoices>(fields.audio);
  const [busy, setBusy] = useState(false);
  const clientsQuery = useClients();
  const startMeetingMutation = useStartMeeting();
  const scheduleMeetingMutation = useScheduleMeeting();
  const createParticipant = useCreateMeetingParticipant();

  const [clientId, setClientId] = useState(fields.clientId);
  const [title, setTitle] = useState(fields.title);
  const [description, setDescription] = useState(fields.description);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>(
    restored?.mode ??
      (searchParams.get("mode") === "schedule" ? "schedule" : "now")
  );

  const [{ date: initialDate, time: initialTime }] = useState(() =>
    nextHour(new Date())
  );
  const [selectedDate, setSelectedDate] = useState(
    restored?.date ?? initialDate
  );
  const [selectedTime, setSelectedTime] = useState(
    restored?.time ?? initialTime
  );
  const scheduledAtLocal = `${selectedDate}T${selectedTime}`;
  const scheduled = scheduleMode === "schedule";
  const noSource = !(scheduled || audio.microphone || audio.systemAudio);
  const [error, setError] = useState<string | null>(null);

  const dateShortcuts = useMemo(() => {
    const today = new Date();
    const tomorrow = new Date();
    tomorrow.setDate(today.getDate() + 1);

    const nextMonday = new Date();
    const daysToMonday = (1 - today.getDay() + 7) % 7 || 7;
    nextMonday.setDate(today.getDate() + daysToMonday);

    const nextFriday = new Date();
    const daysToFriday = (5 - today.getDay() + 7) % 7 || 7;
    nextFriday.setDate(today.getDate() + daysToFriday);

    return [
      { label: "Today", value: formatDateString(today) },
      { label: "Tomorrow", value: formatDateString(tomorrow) },
      { label: "Next Monday", value: formatDateString(nextMonday) },
      { label: "Next Friday", value: formatDateString(nextFriday) },
    ];
  }, []);

  const timeShortcuts = useMemo(
    () => [
      { label: "9:00 AM", value: "09:00" },
      { label: "11:00 AM", value: "11:00" },
      { label: "1:00 PM", value: "13:00" },
      { label: "3:00 PM", value: "15:00" },
      { label: "5:00 PM", value: "17:00" },
    ],
    []
  );

  const { data: members } = useClientMembers(clientId);

  const [expectedMemberIds, setExpectedMemberIds] = useState<Set<string>>(
    () => new Set(restored?.participantIds ?? draft?.details.participantIds)
  );

  const { data: selectedClient } = useClient(clientId);

  const returningFromClientSetup = Boolean(restored);
  useEffect(() => {
    if (returningFromClientSetup) {
      document.getElementById("meeting-client")?.focus();
    }
  }, [returningFromClientSetup]);

  function createClient(suggestedName: string) {
    cache.setQueryDefaults(["meeting-form-draft"], {
      gcTime: MEETING_DRAFT_GC_TIME,
    });
    cache.setQueryData<MeetingFormDraft>(formKey, {
      clientId,
      title,
      description,
      audio,
      mode: scheduleMode,
      date: selectedDate,
      time: selectedTime,
      participantIds: [...expectedMemberIds],
    });
    navigate("/clients/add", {
      state: { setupKey: setupLocationKey, suggestedName },
    });
  }
  const previewClient = previewStartClient(
    clientId,
    scheduled,
    clientsQuery.data
  );
  const startClient = selectedClient ?? previewClient;
  const isSubmitDisabled = !startClient || busy || noSource;
  function invalidate() {
    for (const key of ["home", "meetings", "meeting-sessions"]) {
      cache.invalidateQueries({ queryKey: [key] });
    }
  }
  async function syncParticipants(meetingId: string) {
    if (expectedMemberIds.size === 0 || !members) {
      return;
    }
    await Promise.all(
      Array.from(expectedMemberIds).map(async (memberId) => {
        const member = members.find((m) => m.id === memberId);
        if (!member) {
          return;
        }
        try {
          await createParticipant.mutateAsync({
            meetingId,
            clientMemberId: member.id,
            externalName: member.name,
            externalEmail: member.email || undefined,
            role: "PARTICIPANT",
          });
        } catch (err) {
          console.error(
            `Failed to create participant for member ${memberId} in meeting ${meetingId}`,
            err
          );
        }
      })
    );
  }

  async function handleScheduleMode(
    scheduledIso: string,
    trimmedTitle: string
  ) {
    const response = await scheduleMeetingMutation.mutateAsync({
      clientId,
      ...(trimmedTitle ? { title: trimmedTitle } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      scheduledAt: scheduledIso,
    });
    await syncParticipants(response.id);
    invalidate();
    cache.removeQueries({ queryKey: formKey, exact: true });
    navigate("/home");
  }

  async function handleStartMode(
    trimmedTitle: string,
    client: NonNullable<typeof startClient>
  ) {
    const details = {
      clientId: client.id,
      title: trimmedTitle,
      description: description.trim(),
      participantIds: [...expectedMemberIds].sort(),
    };
    const previous = matchingSetupDraft(draft, details);
    const resumed = await resumeSetupDraft(previous);
    const session =
      resumed?.session ??
      (await startMeetingMutation.mutateAsync({
        clientId: details.clientId,
        title: details.title,
        description: details.description,
      }));
    if (!resumed) {
      await syncParticipants(session.meetingId);
      invalidate();
      const previousAgenda = cache.getQueryData<AgendaItem[]>(
        agendaDraftKey(previous?.session.sessionId ?? "")
      );
      cache.setQueryData(agendaDraftKey(session.sessionId), previousAgenda);
    }
    const startedAt = resumed?.startedAt ?? Date.now();
    cache.setQueryData<SetupDraft>(draftKey, {
      audio,
      details,
      selectedClientId: clientId,
      session,
      startedAt,
    });
    cache.removeQueries({ queryKey: formKey, exact: true });
    navigate(`/meeting/${session.sessionId}/waiting-room`, {
      state: {
        ...audio,
        role: "host",
        websocketUrl: session.websocketUrl,
        clientName: client.name,
        meetingTitle: trimmedTitle || "Untitled meeting",
        startedAt,
        setupLocationKey,
        allowNameCustomization: session.allowNameCustomization,
        meetingId: session.meetingId,
      },
    });
  }

  async function onSubmit() {
    if (isSubmitDisabled || !startClient) {
      return;
    }
    setBusy(true);
    setError(null);

    try {
      const scheduledIso = scheduledIsoFromForm(scheduleMode, scheduledAtLocal);
      const trimmedTitle = title.trim();

      if (scheduleMode === "schedule") {
        if (!scheduledIso) {
          throw new Error("Pick a date and time for a scheduled meeting");
        }
        if (Date.parse(scheduledIso) <= Date.now()) {
          throw new Error("Choose a future date and time.");
        }
        await handleScheduleMode(scheduledIso, trimmedTitle);
      } else {
        await handleStartMode(trimmedTitle, startClient);
      }
    } catch (requestError) {
      setBusy(false);
      const message =
        requestError instanceof Error
          ? requestError.message
          : "Could not start or schedule meeting";
      setError(message);
    }
  }

  const summary = previewClient
    ? `Preview with ${previewClient.name}`
    : meetingSummary(scheduledAtLocal, scheduled, selectedClient?.name);
  const action = scheduled ? "Schedule meeting" : "Start meeting";
  const problem =
    error ||
    clientsQuery.error?.message ||
    (noSource ? "Enable a microphone or system audio." : "");
  return (
    <main
      className="workspace-shell meeting-setup"
      style={workspaceThemeStyle(
        readAppearance()?.appearance ?? defaultAppearance
      )}
    >
      <h1>New meeting</h1>
      <div className="setup-scroll">
        <div className="setup-body" inert={busy}>
          <section className="setup-fields">
            <div className="setup-top">
              <button
                aria-label="Back"
                disabled={busy}
                onClick={() => navigate(-1)}
                type="button"
              >
                <ArrowLeft size={17} />
              </button>
              <div className="setup-toggle">
                {(["now", "schedule"] as const).map((mode) => (
                  <button
                    aria-pressed={mode === scheduleMode}
                    disabled={busy}
                    key={mode}
                    onClick={() => {
                      setError(null);
                      setScheduleMode(mode);
                    }}
                    type="button"
                  >
                    {mode === "now" ? (
                      <>
                        <Video size={16} />
                        Start now
                      </>
                    ) : (
                      <>
                        <CalendarDays size={16} />
                        Schedule later
                      </>
                    )}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              aria-label="Meeting title"
              className="setup-title"
              disabled={busy}
              maxLength={255}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Untitled meeting"
              rows={2}
              value={title}
            />
            <div className="setup-row">
              <label htmlFor="meeting-client">Client</label>
              <div className="flex items-center gap-2">
                {selectedClient && (
                  <span className="client-mark">
                    {getInitials(selectedClient.name)}
                  </span>
                )}
                <ClientPicker
                  canCreate={canCreateClient}
                  client={selectedClient}
                  disabled={busy}
                  onCreate={createClient}
                  onSelect={(client) => {
                    cache.setQueryData(["client", client.id], client);
                    if (clientId !== client.id) {
                      setClientId(client.id);
                      setExpectedMemberIds(new Set());
                    }
                    setError(null);
                  }}
                />
              </div>
            </div>
            <div className="setup-row">
              <h3>Expected participants</h3>
              {selectedClient ? (
                <ExpectedParticipantsPicker
                  clientId={clientId}
                  key={clientId}
                  onSelectionChange={setExpectedMemberIds}
                  selectedIds={expectedMemberIds}
                />
              ) : (
                <small>Select a client to see their contacts.</small>
              )}
            </div>
            <div className="setup-row">
              <label htmlFor="meeting-description">Context</label>
              <textarea
                disabled={busy}
                id="meeting-description"
                maxLength={2000}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Add notes or a few talking points…"
                rows={4}
                value={description}
              />
            </div>
          </section>
          <div className="setup-pane">
            <MeetingAudio
              active={!(scheduled || busy)}
              choices={audio}
              onChange={setAudio}
            />
            <section className="setup-schedule" inert={!scheduled}>
              <CustomDatePicker
                onChange={(v) => {
                  setSelectedDate(v);
                  setError(null);
                }}
                shortcuts={dateShortcuts}
                value={selectedDate}
              />
              <CustomTimePicker
                onChange={(v) => {
                  setSelectedTime(v);
                  setError(null);
                }}
                shortcuts={timeShortcuts}
                value={selectedTime}
              />
            </section>
          </div>
        </div>
      </div>
      <footer>
        <div>
          <strong>{summary}</strong>
          <small>
            {scheduled
              ? Intl.DateTimeFormat()
                  .resolvedOptions()
                  .timeZone.split("_")
                  .join(" ")
              : "Next up · Waiting room"}
          </small>
          {problem && <small role="alert">{problem}</small>}
        </div>
        <button disabled={isSubmitDisabled} onClick={onSubmit} type="button">
          {busy ? "Please wait…" : action}
          <ArrowRight size={16} />
        </button>
      </footer>
    </main>
  );
}
