import type { SpeakerIdentity } from "../../transcript/utterances/types";
// Role confidence and a shared fallback channel cannot identify a person.
export function attributable(speaker: SpeakerIdentity | undefined) {
  if (!speaker || speaker.nameDisputed || !(speaker.confidence > 0)) {
    return false;
  }
  return (
    (speaker.type !== "TEAM" || !!speaker.userId) &&
    speaker.speakerId !== "spk_999" &&
    speaker.speakerId !== "spk_1999" &&
    !speaker.diarizationIndices.some((i) => i === 999 || i === 1999)
  );
}
