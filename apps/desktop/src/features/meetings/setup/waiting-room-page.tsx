import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useId, useState } from "react";
import { flushSync } from "react-dom";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { getInitials } from "../../../components/avatar";
import { Dropdown } from "../../../components/dropdown";
import { defaultAppearance, readAppearance } from "../../auth/appearance";
import { workspaceThemeStyle } from "../../home/workspace-theme";
import type { AudioDevice } from "../live/capture/use-audio-capture";
import type { AgendaItem } from "../types";
import { useMeeting } from "../use-meeting";
import { useMeetingBrief } from "../use-meeting-brief";
import { useMeetingSessionStatus } from "../use-meeting-session-status";
import { AgendaRow } from "./agenda-row";
import { type AudioChoices, MeetingAudio } from "./meeting-audio";
import {
  agendaDraftKey,
  MEETING_DRAFT_GC_TIME,
  setupDraftKey,
} from "./meeting-draft";
import { waitForNativeMicPreview } from "./mic-preview";
import "../../home/workspace-appearance.css";
import "./meeting-setup.css";
import "./waiting-room.css";

export function WaitingRoomPage() {
  const { sessionId = "" } = useParams();
  return <WaitingRoom key={sessionId} sessionId={sessionId} />;
}

function WaitingRoom({ sessionId }: { sessionId: string }) {
  const { state } = useLocation();
  const navigate = useNavigate();
  const session = useMeetingSessionStatus(sessionId);
  const sessionStatus = session.data;
  const meetingId = state?.meetingId || sessionStatus?.meetingId;
  const { data: meeting } = useMeeting(meetingId);
  const briefQuery = useMeetingBrief(meetingId);
  const brief = briefQuery.data;
  const { agenda, setAgenda, clearDraft } = useAgendaDraft(
    sessionId,
    state?.setupLocationKey
  );
  const [output, setOutput] = useState<AudioDevice>();
  const [joining, setJoining] = useState(false);
  const [audio, setAudio] = useState<AudioChoices>({
    inputId: state?.inputId ?? "",
    microphone: state?.microphone ?? true,
    systemAudio: state?.systemAudio ?? true,
  });
  const host = state?.role === "host";
  const noSource = host && !audio.microphone && !audio.systemAudio;
  const customInputId = useId();
  const discussions = [
    ...(brief?.suggestedAgenda ?? []).map((text, index) => ({
      label: "Suggested",
      text,
      item: { id: `agenda-${index}`, text },
    })),
    ...(brief?.commitments.mine ?? []).map(({ id, text }) => ({
      label: "You",
      text,
      item: { id, text: `Update on: ${text}` },
    })),
    ...(brief?.commitments.theirs ?? []).map(({ id, text }) => ({
      label: "Them",
      text,
      item: { id, text: `Follow up: ${text}` },
    })),
  ];

  function toggle(item: AgendaItem) {
    setAgenda((current) =>
      current.some(({ id }) => id === item.id)
        ? current.filter(({ id }) => id !== item.id)
        : [...current, item]
    );
  }

  async function join() {
    if (joining || noSource) {
      return;
    }
    flushSync(() => setJoining(true));
    await waitForNativeMicPreview();
    await navigate(`/meeting/${sessionId}`, {
      state: { ...state, ...audio, output, pendingAgenda: agenda },
    });
    clearDraft();
    setJoining(false);
  }

  return (
    <main
      className="workspace-shell meeting-setup waiting-room"
      style={workspaceThemeStyle(
        readAppearance()?.appearance ?? defaultAppearance
      )}
    >
      <header>
        <button
          className="waiting-back"
          disabled={joining}
          onClick={() => navigate(-1)}
          type="button"
        >
          <ArrowLeft size={17} /> Back
        </button>
        <span>Waiting room</span>
      </header>
      <div className="waiting-body">
        <section aria-label="Meeting brief" className="waiting-brief">
          <p className="waiting-meta">
            {state?.clientName || "Meeting"}
            {host ? " · You’re hosting" : ""}
          </p>
          <h1>{meeting?.title || state?.meetingTitle || "Meeting"}</h1>
          <Participants participants={meeting?.participants} />
          <BriefSummary
            briefQuery={briefQuery}
            failed={!meetingId && session.isError}
            loading={!meetingId && session.isPending}
            retry={() => (meetingId ? briefQuery.refetch() : session.refetch())}
          />
          <DiscussionPoints
            agenda={agenda}
            discussions={discussions}
            toggle={toggle}
          />
        </section>
        <section aria-label="Your agenda" className="waiting-agenda">
          <div className="waiting-agenda-title">
            <h2>Your agenda</h2>
            <small role="status">
              {agenda.length} {agenda.length === 1 ? "topic" : "topics"}
            </small>
          </div>
          <div className="waiting-agenda-list">
            {agenda.length ? (
              <ol>
                {agenda.map((item, index) => (
                  <AgendaRow
                    first={index === 0}
                    item={item}
                    key={item.id}
                    last={index === agenda.length - 1}
                    onEdit={(text) =>
                      setAgenda((items) =>
                        items.map((candidate) =>
                          candidate.id === item.id
                            ? { ...candidate, text }
                            : candidate
                        )
                      )
                    }
                    onMove={(offset) =>
                      setAgenda((items) =>
                        moveAgendaItem(items, item.id, offset)
                      )
                    }
                    onRemove={() => {
                      toggle(item);
                      document.getElementById(customInputId)?.focus();
                    }}
                  />
                ))}
              </ol>
            ) : (
              <p>Pick a discussion point or write your own.</p>
            )}
          </div>
          <AgendaComposer
            add={(text) => {
              const item = { id: crypto.randomUUID(), text };
              setAgenda((current) => [...current, item]);
            }}
            inputId={customInputId}
          />
        </section>
      </div>
      <footer>
        <HostAudio
          active={!joining}
          choices={audio}
          host={host}
          onChange={setAudio}
          onOutputChange={setOutput}
          output={output}
        />
        <button disabled={joining || noSource} onClick={join} type="button">
          {joining ? "Joining…" : "Join meeting"} <ArrowRight size={16} />
        </button>
      </footer>
    </main>
  );
}

function moveAgendaItem(items: AgendaItem[], id: string, offset: -1 | 1) {
  const from = items.findIndex((item) => item.id === id);
  const to = from + offset;
  const current = items[from];
  const neighbor = items[to];
  if (!(current && neighbor)) {
    return items;
  }
  const reordered = [...items];
  [reordered[from], reordered[to]] = [neighbor, current];
  return reordered;
}

const previewAgenda: AgendaItem[] = import.meta.env.VITE_UI_PREVIEW
  ? [
      { id: "preview-agenda-1", text: "Review the updated prototype" },
      { id: "preview-agenda-2", text: "Decide on the launch date" },
      { id: "preview-agenda-3", text: "Assign owners for follow-ups" },
    ]
  : [];

function useAgendaDraft(sessionId: string, setupLocationKey?: string) {
  const cache = useQueryClient();
  const key = agendaDraftKey(sessionId);
  const { data: agenda = [] } = useQuery<AgendaItem[]>({
    queryKey: key,
    queryFn: skipToken,
    initialData: previewAgenda,
    gcTime: MEETING_DRAFT_GC_TIME,
  });
  return {
    agenda,
    setAgenda: (update: (items: AgendaItem[]) => AgendaItem[]) =>
      cache.setQueryData<AgendaItem[]>(key, (items) => update(items ?? [])),
    clearDraft: () => {
      cache.removeQueries({ queryKey: key, exact: true });
      if (setupLocationKey) {
        cache.removeQueries({
          queryKey: setupDraftKey(setupLocationKey),
          exact: true,
        });
      }
    },
  };
}

function DiscussionPoints({
  discussions,
  agenda,
  toggle,
}: {
  discussions: { item: AgendaItem; label: string; text: string }[];
  agenda: AgendaItem[];
  toggle: (item: AgendaItem) => void;
}) {
  return discussions.length > 0 ? (
    <div className="waiting-section">
      <h2>Discussion points</h2>
      <ul className="waiting-topics">
        {discussions.map(({ item, label, text }) => {
          const selected = agenda.some(({ id }) => id === item.id);
          return (
            <li key={item.id}>
              <button
                aria-pressed={selected}
                onClick={() => toggle(item)}
                type="button"
              >
                <span aria-hidden className="waiting-check">
                  {selected ? "✓" : "+"}
                </span>
                <span>{text}</span>
                <small>{label}</small>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  ) : null;
}

function AgendaComposer({
  inputId,
  add,
}: {
  inputId: string;
  add: (text: string) => void;
}) {
  const [customText, setCustomText] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const text = customText.trim();
        if (text) {
          add(text);
          setCustomText("");
        }
      }}
    >
      <input
        aria-label="Add a discussion point"
        id={inputId}
        onChange={(event) => setCustomText(event.target.value)}
        placeholder="Add a discussion point…"
        value={customText}
      />
      <button
        aria-label="Add discussion point"
        disabled={!customText.trim()}
        type="submit"
      >
        +
      </button>
    </form>
  );
}

function Participants({
  participants,
}: {
  participants: NonNullable<
    ReturnType<typeof useMeeting>["data"]
  >["participants"];
}) {
  return participants?.length ? (
    <ul aria-label="Expected participants" className="waiting-people">
      {participants.map((person) => {
        const name = person.user?.name || person.externalName || "Unknown";
        return (
          <li key={person.id}>
            <span aria-hidden>{getInitials(name)}</span>
            {name}
            {person.role === "HOST" && <small>Host</small>}
          </li>
        );
      })}
    </ul>
  ) : null;
}

function BriefSummary({
  briefQuery,
  loading,
  failed,
  retry,
}: {
  briefQuery: ReturnType<typeof useMeetingBrief>;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const { data: brief, isLoading, isError } = briefQuery;
  if (!brief && (loading || isLoading)) {
    return (
      <div className="waiting-section">
        <h2>Where you left off</h2>
        <p role="status">Loading meeting brief…</p>
      </div>
    );
  }
  if (!brief && (failed || isError)) {
    return (
      <div className="waiting-section">
        <h2>Where you left off</h2>
        <p>Couldn’t load the meeting brief.</p>
        <button onClick={retry} type="button">
          Try again
        </button>
      </div>
    );
  }
  return (
    <div className="waiting-section">
      <h2>Where you left off</h2>
      <p>{brief?.tldr || "There’s no previous meeting context yet."}</p>
      {!!brief?.landmines.length && (
        <div className="waiting-note">
          <h3>Keep in mind</h3>
          <ul>
            {brief.landmines.map(({ id, text }) => (
              <li key={id}>{text}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function HostAudio({
  host,
  active,
  choices,
  onChange,
  output,
  onOutputChange,
}: {
  host: boolean;
  active: boolean;
  choices: AudioChoices;
  onChange: (choices: AudioChoices) => void;
  output?: AudioDevice;
  onOutputChange: (output: AudioDevice | undefined) => void;
}) {
  if (!host) {
    return <small>Joining as a participant</small>;
  }
  return (
    <MeetingAudio
      active={active}
      choices={choices}
      compact
      onChange={onChange}
      systemAudioSource={output ? `System audio · ${output.name}` : undefined}
    >
      {choices.systemAudio && navigator.platform.startsWith("Mac") && (
        <AppPicker onChange={onOutputChange} output={output} />
      )}
    </MeetingAudio>
  );
}

function AppPicker({
  output,
  onChange,
}: {
  output: AudioDevice | undefined;
  onChange: (output: AudioDevice | undefined) => void;
}) {
  const [apps, setApps] = useState<AudioDevice[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  async function choose() {
    setLoading(true);
    try {
      const sources = await invoke<AudioDevice[]>(
        "audio_capture_list_devices",
        { outputs: true }
      );
      setApps(sources);
      setMessage(sources.length ? "" : "No applications available.");
    } catch {
      setMessage(
        "Allow screen and system audio recording for Larity in System Settings, then retry."
      );
    } finally {
      setLoading(false);
    }
  }
  return (
    <section className="waiting-app-picker">
      <p>
        System audio includes other apps unless you choose one. An app can
        include multiple calls or tabs.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          className="underline"
          disabled={loading}
          onClick={choose}
          type="button"
        >
          {apps.length ? "Refresh applications" : "Choose one application"}
        </button>
        {apps.length > 0 && (
          <Dropdown
            aria-label="Application for system audio"
            className="max-w-full rounded bg-bg px-2 py-1"
            onValueChange={(value) =>
              onChange(apps.find((app) => app.id === value))
            }
            options={[
              { value: "", label: "All applications" },
              ...(output && !apps.some((app) => app.id === output.id)
                ? [{ value: output.id, label: `${output.name} (unavailable)` }]
                : []),
              ...apps.map((app) => ({ value: app.id, label: app.name })),
            ]}
            value={output?.id ?? ""}
          />
        )}
      </div>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
