import { z } from "zod";

export const speakerIdentity = z.object({
  confidence: z.number().min(0).max(1),
  diarizationIndices: z.array(z.int().nonnegative()),
  isCurrentUser: z.boolean(),
  isHost: z.boolean().optional(),
  name: z.string().min(1),
  nameDisputed: z.boolean().optional(),
  speakerId: z.string().min(1),
  type: z.enum(["TEAM", "EXTERNAL"]),
  userId: z.string().min(1).optional(),
});

export type SpeakerIdentity = z.infer<typeof speakerIdentity>;
export type SpeakerType = SpeakerIdentity["type"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A speaker record can retain the last account while its attribution
// is disputed. Do not use that account to release new private content.
export function verifiedTeamSpeaker(speaker: unknown, recipient: unknown) {
  return (
    isRecord(speaker) &&
    speaker.type === "TEAM" &&
    typeof recipient === "string" &&
    recipient.length > 0 &&
    speaker.userId === recipient &&
    (speaker.nameDisputed === undefined || speaker.nameDisputed === false) &&
    typeof speaker.confidence === "number" &&
    speaker.confidence > 0 &&
    speaker.confidence <= 1
  );
}

// A live VAD assignment need not be persisted. An explicit assignment
// supersedes that evidence, even when the former speaker remains a member.
export function speakerStillAssigned(
  speakerMappings: unknown,
  userId: string,
  indices: unknown
) {
  if (speakerMappings === undefined || speakerMappings === null) {
    return true;
  }
  if (
    !(isRecord(speakerMappings) && Array.isArray(indices) && indices.length)
  ) {
    return false;
  }
  return indices.every((index) => {
    if (!Number.isInteger(index) || index < 0 || index >= 1999) {
      return false;
    }
    if (index < 1000) {
      return true;
    }
    const entry =
      Object.getOwnPropertyDescriptor(speakerMappings, index) ??
      Object.getOwnPropertyDescriptor(speakerMappings, `spk_${index}`);
    if (!entry) {
      return true;
    }
    const slot: unknown = entry.value;
    return (
      isRecord(slot) &&
      !("clientMemberId" in slot) &&
      isRecord(slot.speaker) &&
      (slot.speaker.nameDisputed === undefined ||
        slot.speaker.nameDisputed === false) &&
      slot.speaker.type === "TEAM" &&
      slot.speaker.userId === userId
    );
  });
}

// A manual assignment can split one remote teammate into distinct voices.
// Never send roster or account metadata from the host's control message.
export const speakerRoleChange = z.strictObject({
  type: z.literal("participant_role_changed"),
  sessionId: z.string().min(1),
  previousId: z.string().min(1),
  speakers: z
    .array(
      speakerIdentity
        .strict()
        .refine(
          (s) =>
            !(s.isCurrentUser || s.isHost) &&
            s.diarizationIndices.length > 0 &&
            s.diarizationIndices.every(
              (index) => index >= 1000 && index < 1999
            ) &&
            !(s.type === "EXTERNAL" && s.userId)
        )
    )
    .min(1)
    .max(999),
});

const remote = /^(?:spk_)?(1\d{3})$/u;

// The system-audio channel starts at 1000. Index 1999 is the shared
// fallback for speech that Deepgram could not assign to a voice.
export function remoteIndex(input: string): number | null {
  const match = remote.exec(input);
  const value = Number(match?.[1]);
  return value >= 1000 && value < 1999 ? value : null;
}
export function speakerLabel(index: number) {
  if (index === 999 || index === 1999) {
    return "Unknown speaker";
  }
  return `Speaker ${index >= 1000 ? index - 999 : index + 1}`;
}

// Marking the role as external sets confidence to one, even if the voice
// still only has a numbered label. A contact always requires separate approval.
export function unconfirmedRemoteIndex(speaker: SpeakerIdentity) {
  const index = remoteIndex(speaker.speakerId);
  if (
    index === null ||
    speaker.type !== "EXTERNAL" ||
    speaker.userId ||
    speaker.isCurrentUser ||
    speaker.nameDisputed ||
    speaker.diarizationIndices?.length !== 1 ||
    speaker.diarizationIndices[0] !== index
  ) {
    return null;
  }
  return speaker.confidence === 0 || speaker.name === speakerLabel(index)
    ? index
    : null;
}

const greeting =
  /^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?:[ ,]+(?:all|everyone|everybody|team|folks))?[\s,.!]+/iu;
const intro = /^(?:my name(?: is|['’]s)|i am|i['’]m)\s+/iu;
const demonstrative = /^this is\s+/iu;
const speaking = /^([^.!?,:;]{1,75}?)\s+speaking(?=$|[.,!])/iu;
const ending =
  /[.,!;:]|\s+(?:from|with|here|calling|and)\b|\s+speaking(?=$|[.,!])/iu;
const correction =
  /\b(?:sorry|correction|i meant|actually|rather|(?:i am|i['’]m)(?!\s+(?:here|calling|joining|from|with|on|working|looking|responsible)\b)|my name(?: is|['’]s))\b/iu;
const negation = /^[^.!?]*\bnot\b|[.!?]\s*not\b/iu;
const denial =
  /^(?:no,?\s+)?(?:(?:i am|i['’]m|my name is|my name['’]s)\s+not|my name isn['’]t)\s+([^.!?,:;]{1,75})(?=$|[.,!;:])/iu;
const token = /^\p{L}[\p{L}\p{M}'’-]{0,35}$/u;
const capitalized = /^\p{Lu}[\p{Ll}\p{M}]+(?:[-'’]\p{Lu}[\p{L}\p{M}]+)*$/u;
const nonName =
  /\b(?:customer|support|technical|sales|company|product|project|team|report|review|engineering|department|meeting|weekly|taking|notes|everyone|here|calling|speaking|sir|your|our|test)\b/iu;
const space = /\s+/u;
const apostrophes = /’/gu;
const openingQuestion = /^[^.!?;:]*\?/u;
const personalFollowUp = /,[^.!?,;:]*\b(?:me|us)\?$/iu;
const introducingAnother = /^,\s*(?:my|our|your|their|who|whose|whom)\b/iu;
const jointName = /^,?\s+and\s+([^,.!?;:\s]+)/iu;
const possessive = /['’]s$/iu;
const normalized = (name: string) =>
  name.normalize("NFC").replace(apostrophes, "'").trim().toLowerCase();

// “This is” can introduce a colleague or ask the listener to confirm
// their identity. Keep a separate personal question like “can you hear me?”
function ambiguousIntroduction(tail: string, self: boolean) {
  const question = openingQuestion.exec(tail)?.[0];
  if (question && !personalFollowUp.test(question)) {
    return true;
  }
  if (self) {
    return false;
  }
  const partner = jointName.exec(tail)?.[1];
  return (
    introducingAnother.test(tail) || (!!partner && capitalized.test(partner))
  );
}

// Inspect only the beginning of final speech. A token from a greeting,
// handoff or quoted introduction elsewhere is not evidence of identity.
export function introduction(text: string) {
  const source = text.trim().normalize("NFC");
  const body = source.replace(greeting, "");
  const asSpeaker = speaking.exec(body)?.[1];
  const self = intro.exec(body)?.[0];
  const lead =
    self ??
    (body !== source || asSpeaker ? demonstrative.exec(body)?.[0] : undefined);
  if (!(lead || asSpeaker)) {
    return;
  }
  const remaining = lead ? body.slice(lead.length) : body;
  if (
    correction.test(remaining) ||
    negation.test(remaining) ||
    remaining.startsWith("?")
  ) {
    return;
  }
  const name = (lead ? remaining.split(ending, 1)[0] : asSpeaker)?.trim();
  if (
    !name ||
    name.length > 75 ||
    possessive.test(name) ||
    nonName.test(name) ||
    ambiguousIntroduction(remaining.slice(name.length), !!self)
  ) {
    return;
  }
  const parts = name.split(space);
  if (parts.length > 4 || !parts.every((word) => token.test(word))) {
    return;
  }
  // A display hint requires stronger evidence than a roster lookup. It
  // never changes the person's role, permissions or persisted contact.
  const identified =
    !!asSpeaker || body !== source || lead?.toLowerCase().startsWith("my name");
  const properName = parts.every((word) => capitalized.test(word));
  const fullName = properName && parts.length >= 2;
  const hint = identified && fullName ? parts.join(" ") : undefined;
  const asserted = !!(
    fullName ||
    (identified && (lead?.toLowerCase().startsWith("my name") || properName))
  );
  return { name: parts.join(" "), hint, asserted };
}

function deniedName(text: string) {
  return denial.exec(text.trim().replace(greeting, ""))?.[1]?.trim();
}

// Keep a denial visible when approval arrives after the next final.
// Ordinary negations like “I'm not sure” are not speaker boundaries.
export function startsSpeakerStatement(text: string) {
  return (
    !!introduction(text) ||
    !!deniedName(text)
      ?.split(space)
      .every((word) => capitalized.test(word))
  );
}

// Contradictory speech can suspend an existing name. Only a matching
// full introduction can restore it. Neither outcome selects a new contact.
export function spokenNameEvidence(text: string, confirmed: string) {
  const intro = introduction(text);
  const expected = normalized(confirmed);
  if (!intro) {
    const denied = deniedName(text);
    return denied && normalized(denied) === expected ? "different" : undefined;
  }
  const spoken = normalized(intro.name);
  if (spoken === expected) {
    return spoken.includes(" ") ? "same" : undefined;
  }
  if (
    !intro.asserted ||
    (!spoken.includes(" ") && expected.split(space, 1)[0] === spoken)
  ) {
    return;
  }
  return "different";
}

export function directoryMatch<T extends { name: string }>(
  text: string,
  members: readonly T[]
): T | undefined {
  const spoken = introduction(text);
  if (!spoken) {
    return;
  }
  const name = normalized(spoken.name);
  const matches = members.filter((member) => {
    const candidate = normalized(member.name);
    return (
      candidate === name ||
      (!name.includes(" ") && candidate.split(space, 1)[0] === name)
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}
