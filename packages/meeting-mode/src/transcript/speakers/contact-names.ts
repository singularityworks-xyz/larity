import {
  remoteIndex,
  speakerLabel,
  spokenNameEvidence,
} from "@larity/contracts/speakers";
import {
  createUnidentifiedSpeaker,
  type SpeakerIdentity,
  type Utterance,
} from "../utterances/types";

function withheld(index: number) {
  return {
    ...createUnidentifiedSpeaker(index),
    name: "Unknown speaker",
    nameDisputed: true,
  };
}

// A speaker number may cover several people. If the person introduced
// themselves, never apply that confirmation to earlier anonymous turns.
export function beforeIntroduction(
  turns: Utterance[],
  nameFor: (index: number) => string | undefined
) {
  const starts = new Map<string, number>();
  for (const turn of turns) {
    const { speaker } = turn;
    if (
      turn.channel !== 1 ||
      speaker.type !== "EXTERNAL" ||
      starts.has(speaker.speakerId)
    ) {
      continue;
    }
    const index = remoteIndex(speaker.speakerId);
    const name = index === null ? undefined : nameFor(index);
    if (name && spokenNameEvidence(turn.text, name) === "same") {
      starts.set(speaker.speakerId, turn.startOffset);
    }
  }
  return new Set(
    turns.filter(
      (turn) =>
        turn.channel === 1 &&
        !turn.speaker.confidence &&
        turn.startOffset < (starts.get(turn.speaker.speakerId) ?? 0)
    )
  );
}

export class ContactNames {
  private readonly disputed = new Map<string, Set<string>>();

  close(sessionId: string) {
    this.disputed.delete(sessionId);
  }

  observe(
    sessionId: string,
    speaker: SpeakerIdentity,
    text: string,
    suspended = this.disputed.get(sessionId)?.has(speaker.speakerId) ?? false
  ): SpeakerIdentity {
    const index = remoteIndex(speaker.speakerId);
    if (
      index === null ||
      speaker.type !== "EXTERNAL" ||
      speaker.userId ||
      !speaker.confidence ||
      speaker.name === speakerLabel(index)
    ) {
      return speaker;
    }
    const evidence = spokenNameEvidence(text, speaker.name);
    if (evidence === "different" || (suspended && evidence !== "same")) {
      const disputed = this.disputed.get(sessionId) ?? new Set<string>();
      disputed.add(speaker.speakerId);
      this.disputed.set(sessionId, disputed);
      return withheld(index);
    }
    this.disputed.get(sessionId)?.delete(speaker.speakerId);
    return speaker;
  }

  reidentify(
    sessionId: string,
    turns: Utterance[],
    requested: SpeakerIdentity
  ) {
    const earlier =
      requested.type === "EXTERNAL" && requested.confidence > 0
        ? beforeIntroduction(turns, () => requested.name)
        : undefined;
    let suspended = false;
    return turns.map((turn) => {
      const speaker = this.observe(
        sessionId,
        requested,
        turn.text,
        suspended || !!turn.speaker.nameDisputed || !!earlier?.has(turn)
      );
      suspended = !!speaker.nameDisputed;
      return { turn, speaker };
    });
  }
}
