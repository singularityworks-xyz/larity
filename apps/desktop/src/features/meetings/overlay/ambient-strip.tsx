import type { OverlaySpeaker, OverlayTeammate } from "./types";

export function AmbientStrip({
  currentTopic,
  constraintCount,
  currentSpeaker,
  connectedTeammates,
  isMicActive,
}: {
  currentTopic: string | null;
  constraintCount: number;
  currentSpeaker: OverlaySpeaker | null;
  connectedTeammates: OverlayTeammate[];
  isMicActive: boolean;
}) {
  const speaker = isMicActive ? "You" : currentSpeaker?.name;
  const context = [currentTopic, speaker].filter(Boolean).join(" · ");
  if (!(context || constraintCount || connectedTeammates.length)) {
    return null;
  }
  return (
    <div className="island-context">
      <span title={context}>{context}</span>
      {constraintCount > 0 && (
        <small>
          {constraintCount}{" "}
          {constraintCount === 1 ? "constraint" : "constraints"}
        </small>
      )}
      {connectedTeammates.slice(0, 4).map((person) => (
        <b key={person.id} title={person.name}>
          {person.initials}
        </b>
      ))}
      {connectedTeammates.length > 4 && (
        <small>+{connectedTeammates.length - 4}</small>
      )}
    </div>
  );
}
