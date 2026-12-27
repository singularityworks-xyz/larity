import {
  directoryMatch,
  remoteIndex,
  speakerLabel,
  spokenNameEvidence,
} from "@larity/contracts/speakers";
import {
  createDisputedSpeaker,
  type SpeakerIdentity,
  type Utterance,
} from "../utterances/types";

// A speaker number may cover several people. If the person introduced
// themselves, never apply that confirmation to earlier anonymous turns.
function beforeIntroduction(turns: Utterance[], name: string) {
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
    if (index !== null && directoryMatch(turn.text, [{ name }])) {
      starts.set(speaker.speakerId, turn.startOffset);
    }
  }
  return new Set(
    turns.filter(
      (turn) =>
        turn.channel === 1 &&
        (!turn.speaker.confidence || turn.speaker.name !== name) &&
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
      return createDisputedSpeaker(index);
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
        ? beforeIntroduction(turns, requested.name)
        : undefined;
    const index = remoteIndex(requested.speakerId);
    let suspended = false;
    return turns.map((turn) => {
      const speaker = this.observe(
        sessionId,
        requested,
        turn.text,
        suspended || (!earlier?.has(turn) && !!turn.speaker.nameDisputed)
      );
      // Earlier unknown turns are outside the confirmation window. A
      // competing introduction still suspends the name until a full match.
      suspended = !!speaker.nameDisputed;
      if (index !== null && earlier?.has(turn)) {
        return { turn, speaker: createDisputedSpeaker(index) };
      }
      // A role can change without confirming an identity. Keep the dispute
      // on the turn so a later confirmation must still resolve it.
      if (
        index !== null &&
        turn.speaker.nameDisputed &&
        !speaker.userId &&
        speaker.name === speakerLabel(index)
      ) {
        return { turn, speaker: { ...speaker, nameDisputed: true } };
      }
      return { turn, speaker };
    });
  }
}
