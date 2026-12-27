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

const greeting =
  /^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?:[ ,]+(?:all|everyone|everybody|team|folks))?[\s,.!]+/iu;
const intro = /^(?:my name is|i am|i['’]m)\s+/iu;
const demonstrative = /^this is\s+/iu;
const speaking = /^([^.!?,:;]{1,75}?)\s+speaking(?=$|[.,!])/iu;
const ending = /[.,!;:]|\s+(?:from|with|here|calling|and)\b/iu;
const correction =
  /\b(?:sorry|correction|i meant|actually|rather|(?:i am|i['’]m)(?!\s+(?:here|calling|joining|from|with|on|working|looking|responsible)\b)|my name is|not)\b/iu;
const token = /^\p{L}[\p{L}\p{M}'’-]{0,35}$/u;
const capitalized = /^\p{Lu}[\p{Ll}\p{M}]+(?:[-'’]\p{Lu}[\p{L}\p{M}]+)*$/u;
const nonName =
  /\b(?:customer|support|technical|sales|company|product|project|team|report|review|engineering|department|meeting|weekly|taking|notes|everyone|here|calling|speaking|sir|your|our|test)\b/iu;
const space = /\s+/u;
const apostrophes = /’/gu;
const possessive = /['’]s$/iu;
const normalized = (name: string) =>
  name.normalize("NFC").replace(apostrophes, "'").trim().toLowerCase();

// Inspect only the beginning of final speech. A token from a greeting,
// handoff or quoted introduction elsewhere is not evidence of identity.
export function introduction(text: string) {
  const source = text.trim().normalize("NFC");
  const body = source.replace(greeting, "");
  const asSpeaker = speaking.exec(body)?.[1];
  const lead =
    intro.exec(body)?.[0] ??
    (body === source ? undefined : demonstrative.exec(body)?.[0]);
  if (!(lead || asSpeaker)) {
    return;
  }
  const remaining = lead ? body.slice(lead.length) : body;
  if (correction.test(remaining) || remaining.startsWith("?")) {
    return;
  }
  const name = (lead ? remaining.split(ending, 1)[0] : asSpeaker)?.trim();
  if (
    !name ||
    name.length > 75 ||
    possessive.test(name) ||
    nonName.test(name)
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

// Contradictory speech can suspend an existing name. Only a matching
// full introduction can restore it. Neither outcome selects a new contact.
export function spokenNameEvidence(text: string, confirmed: string) {
  const intro = introduction(text);
  if (!intro) {
    return;
  }
  const spoken = normalized(intro.name);
  const expected = normalized(confirmed);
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
