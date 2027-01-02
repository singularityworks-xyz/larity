import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../../lib/api";
import type { MeetingAlert } from "../alerts/types";
import { usePillControls } from "../overlay/use-pill-controls";
import { AmbientStatusBar } from "./ambient-status-bar";
import type { AudioSources } from "./capture/use-audio-capture";
import { LiveAlert } from "./live-alert";
import { LiveAudioControls } from "./live-audio-controls";
import { LiveWorkspace } from "./live-workspace";
import { MeetingHeader } from "./meeting-header";
import { MeetingSidebar } from "./meeting-sidebar";
import { PreviewOverlay } from "./preview-overlay";
import { TopicsTimeline } from "./topics-timeline";
import { TranscriptStream } from "./transcript-stream";
import type { LiveCommitment, LiveParticipant, LiveUtterance } from "./types";

const roster: LiveParticipant[] = (
  [
    ["alex", "Alex Morgan", "TEAM"],
    ["sam", "Sam Rivera", "TEAM"],
    ["maya", "Maya Chen", "EXTERNAL"],
    ["daniel", "Daniel Park", "EXTERNAL"],
  ] as const
).map(([id, name, type]) => ({
  id,
  name,
  type,
  isConnected: true,
  confidence: 0.98,
  isHost: id === "alex",
  isSelf: id === "alex",
}));

function teamSide(person: LiveParticipant) {
  return person.isSelf ? "team_self" : "team";
}

const agenda = [
  "Introductions",
  "Rollout requirements",
  "Pricing discussion",
  "Integration timeline",
  "Next steps",
].map((text, index) => ({ id: `preview-${index}`, text, done: index < 2 }));

const lines = [
  [
    2,
    42,
    "Engineering can pilot with 24 seats. I want to make sure support has a chance to use it before we roll out to all three teams.",
  ],
  [
    3,
    138,
    "I’ll send the security checklist this afternoon. SSO is the only item that needs a separate review.",
  ],
  [
    0,
    492,
    "Let’s give engineering two weeks on the new invitation flow. Sam can look at activation data before we add Design and Support.",
  ],
  [
    1,
    576,
    "I can share activation numbers after the first week. Can we track people who opened the invite but didn’t finish setup?",
  ],
  [
    2,
    1366,
    "We’re looking at 120 seats across three teams. What would that look like on an annual plan?",
  ],
  [
    0,
    1388,
    "I’ll send you a revised proposal by Friday with both the monthly and annual pricing.",
  ],
  [
    3,
    1415,
    "Please include the pilot in the proposal. We can give procurement a more realistic adoption estimate once engineering has tried it.",
  ],
  [
    2,
    1452,
    "If we commit to the full year, could you bring the price down by 25%?",
  ],
  [
    0,
    1465,
    "I’ll check with our pricing team before quoting a discount. The pilot scope can stay as discussed.",
  ],
  [
    2,
    1475,
    "That works. I’ll ask Finance to send us their approval timeline, so we can set a realistic decision date.",
  ],
] as const;

const inputs = [
  { id: "built-in", name: "Built-in microphone", is_default: true },
  { id: "usb", name: "USB microphone", is_default: false },
];
const outputs = [
  { id: "meet", name: "Google Chrome", is_default: true },
  { id: "zoom", name: "Zoom", is_default: false },
];

export function LivePreview({
  clientName = "Atlas Labs",
  meetingTitle = "Product rollout discussion",
  pendingAgenda,
  meetingId,
  role,
}: {
  clientName?: string;
  meetingTitle?: string;
  meetingId: string;
  pendingAgenda?: { id: string; text: string }[];
  role?: "host" | "participant";
}) {
  const navigate = useNavigate();
  const isHost = role !== "participant";
  const [started] = useState(() => Date.now() - 1_458_000);
  const [participants, setParticipants] = useState(roster);
  const [length, setLength] = useState(8);
  const [focus, setFocus] = useState<string | null>(null);
  const [topic, setTopic] = useState("2");

  const [muted, setMuted] = useState(false);
  const nameKey = `larity-preview-names:${meetingId}`;
  const [names, setNames] = useState(
    () => sessionStorage.getItem(nameKey) === "true"
  );
  const [visibleAlert, setVisibleAlert] = useState(true);
  const [alertExpanded, setAlertExpanded] = useState<string | null>(null);
  const [endBusy, setEndBusy] = useState(false);
  const [endError, setEndError] = useState(false);
  const [end, setEnd] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [sources, setSources] = useState<AudioSources>({
    mic: "",
    system: isHost ? "" : null,
  });
  const restoreIsland = usePillControls({
    confirming: end,
    sessionId: meetingId,
    isHost,
    sources,
    changeSources: setSources,
    alertsMuted: muted,
    onToggleAlerts: () => setMuted((value) => !value),
    busy: endBusy,
    onEnd: () => setEnd(true),
  });
  const active = sources.mic !== null || sources.system !== null;
  const clearFocus = useCallback(() => setFocus(null), []);
  const utterances: LiveUtterance[] = lines
    .slice(0, length)
    .map(([speaker, offset, text], index) => {
      const person = participants[speaker];
      if (!person) {
        throw new Error("Missing preview speaker");
      }
      return {
        id: `preview-line-${index}`,
        speakerId: person.id,
        speakerName: person.name,
        speakerType: person.type === "EXTERNAL" ? "external" : teamSide(person),
        timestamp: started + offset * 1000,
        text,
        isCommitment: index === 1 || index === 5,
        hasAlert: index === 7,
      };
    });
  const commitments: LiveCommitment[] = utterances
    .filter((row) => row.isCommitment)
    .map((row) => ({
      id: row.id,
      sourceUtteranceId: row.id,
      speakerId: row.speakerId,
      speakerName: row.speakerName,
      status: "CONFIRMED",
      text:
        row.speakerId === "alex"
          ? "Send revised proposal"
          : "Share security checklist",
      timestamp: row.timestamp,
    }));
  const topics = ["Introductions", "Pilot rollout", "Pricing and scope"].map(
    (label, index) => ({
      id: String(index),
      label,
      startedAt: started + ([0, 480_000, 1_340_000][index] ?? 0),
    })
  );
  const alerts: MeetingAlert[] = [
    {
      id: "preview-discount",
      category: "policy_violation",
      severity: "high",
      timestamp: started + 1_452_000,
      title: "Pricing approval",
      message: "Discounts above 20% require manager approval.",
      suggestion:
        "Confirm the pilot scope and follow up on pricing after approval.",
      evidence: {
        utterance: lines[7][2],
        reasoning:
          "The requested 25% discount exceeds the workspace approval threshold.",
      },
      routing: "personal",
      isShared: false,
      confidence: 0.99,
      triggerTier: 1,
    },
  ];

  useEffect(() => {
    if (!active || length >= lines.length) {
      return;
    }
    const timer = setTimeout(() => setLength(length + 1), 12_000);
    return () => clearTimeout(timer);
  }, [active, length]);

  async function finishPreview() {
    setEndBusy(true);
    setEndError(false);
    try {
      if (isHost) {
        await api.post(`/meetings/${meetingId}/preview-finish`, {});
      }
      navigate(`/meeting-post/${meetingId}`);
    } catch {
      setEndError(true);
    } finally {
      setEndBusy(false);
    }
  }

  return (
    <LiveWorkspace
      alertCount={alerts.length}
      alerts={
        !(restoreIsland || muted) &&
        visibleAlert &&
        alerts[0] && (
          <div className="live-notifications">
            <LiveAlert
              alert={alerts[0]}
              expandedId={alertExpanded}
              onDismiss={() => setVisibleAlert(false)}
              onToggleExpand={(id) =>
                setAlertExpanded(alertExpanded === id ? null : id)
              }
            />
          </div>
        )
      }
      audio={
        <>
          <PreviewOverlay
            micOff={sources.mic === null}
            muted={muted}
            onRestore={restoreIsland}
            params={{
              clientName,
              meetingTitle,
              userId: "alex",
              role: isHost ? "host" : "participant",
              sessionId: meetingId,
              startedAt: started,
            }}
            snapshot={{
              sessionId: meetingId,
              captureActive: active,
              participants,
              topic: topics.find((item) => item.id === topic)?.label ?? null,
              commitmentIds: commitments.map((item) => item.id),
              constraintCount: 1,
              alerts: alerts.flatMap((alert) => [
                {
                  ...alert,
                  id: "preview-pilot",
                  category: "scope_creep" as const,
                  severity: "medium" as const,
                  timestamp: started + 1_410_000,
                  title: "Pilot scope",
                  message: "The pilot is outside the original scope.",
                  suggestion:
                    "Agree on a team size and end date before adding it to the proposal.",
                  evidence: {
                    utterance: lines[6][2],
                    reasoning:
                      "The first proposal covered the annual rollout only.",
                  },
                },
                alert,
                {
                  ...alert,
                  id: "preview-owner",
                  category: "missing_clarity" as const,
                  severity: "low" as const,
                  title: "Pilot owner",
                  message: "Who will lead the pilot?",
                  suggestion:
                    "Ask Daniel to name an engineering lead before the call ends.",
                  evidence: {
                    utterance: lines[6][2],
                    reasoning:
                      "The team discussed testing the rollout but hasn’t assigned an owner.",
                  },
                },
              ]),
            }}
          />
          <LiveAudioControls
            inputs={inputs}
            micOnly={!isHost}
            onChange={setSources}
            outputs={outputs}
            platform="mac"
            sources={sources}
          />
          {active && (
            <span
              aria-label="Simulated audio"
              className="live-demo-wave"
              role="img"
            >
              {[4, 9, 16, 8, 20, 13, 6, 14, 22, 12, 7, 15, 10, 5].map(
                (height, i) => (
                  <i
                    key={height}
                    style={{ height, animationDelay: `${-i * 0.37}s` }}
                  />
                )
              )}
            </span>
          )}
        </>
      }
      conversation={
        <>
          <TopicsTimeline
            activeTopicId={topic}
            meetingStartedAtMs={started}
            onSelectTopic={(item) => {
              setTopic(item.id);
              setFocus(
                utterances.find((row) => row.timestamp >= item.startedAt)?.id ??
                  null
              );
            }}
            topics={topics}
          />
          <TranscriptStream
            alertHistory={alerts}
            bookmarkKey={`larity-live-highlights:demo:${meetingId}`}
            livePartial={
              active && length === 9
                ? {
                    text: "That works. I’ll ask Finance…",
                    channel: 0,
                    ts: started + 1_470_000,
                  }
                : null
            }
            meetingStartedAtMs={started}
            onConsumedScrollTarget={clearFocus}
            scrollTargetId={focus}
            utterances={utterances}
          />
        </>
      }
      header={
        <MeetingHeader
          alertsMuted={muted}
          allowNameCustomization={names}
          clientName={clientName}
          isEndingBusy={endBusy}
          isHost={isHost}
          isStreamActive={active}
          meetingTitle={meetingTitle}
          onEndMeeting={() => setEnd(true)}
          onMuteAlertsToggle={() => setMuted(!muted)}
          onToggleNameCustomization={() => {
            sessionStorage.setItem(nameKey, String(!names));
            setNames(!names);
          }}
          participants={participants}
          startedAtMs={started}
        />
      }
      onRestoreIsland={restoreIsland}
      sessionActions={
        end && (
          <div
            className="flex flex-wrap items-center gap-2 border-border border-b px-4 py-2"
            role="alert"
          >
            <span>
              {isHost
                ? "End the preview meeting?"
                : "Leave the preview meeting?"}
            </span>
            <button
              className="live-control"
              onClick={() => setEnd(false)}
              type="button"
            >
              Stay
            </button>
            <button
              className="live-end"
              disabled={saveError || endBusy}
              onClick={finishPreview}
              type="button"
            >
              Finish and leave
            </button>
            {endError && <span>Couldn’t finish the preview. Try again.</span>}
            {saveError && <span>Save or copy your notes first.</span>}
          </div>
        )
      }
      sidebar={(panel) => (
        <MeetingSidebar
          alertHistory={alerts}
          clientId="atlas"
          commitments={commitments}
          initialNotes={
            "Pilot with engineering for two weeks.\nConfirm rollout owner before Friday."
          }
          meetingId={meetingId}
          meetingStartedAtMs={started}
          onChangeRole={
            isHost
              ? (id, type) =>
                  setParticipants((current) =>
                    current.map((person) =>
                      person.id === id ? { ...person, type } : person
                    )
                  )
              : undefined
          }
          onEvidenceClick={setFocus}
          onSaveError={setSaveError}
          panel={panel}
          participants={participants}
          pendingAgenda={pendingAgenda?.length ? pendingAgenda : agenda}
          preview
          sessionId={meetingId}
          userId="demo"
          utterances={utterances}
        />
      )}
      summary={
        <AmbientStatusBar
          constraintCount={1}
          contradictionCount={0}
          currentTopic="Pricing and scope"
          externalCommitmentCount={1}
          isStreamActive={active}
          participants={participants}
          teamCommitmentCount={1}
        />
      }
    />
  );
}
