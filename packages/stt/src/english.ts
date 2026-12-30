// Match only the wording. The decision layer checks speaker attribution,
// surrounding qualifications and source evidence separately.
const exclusive =
  /^(?:(?:okay|ok|so|i mean)[, ]+){0,2}(?:no ?one else|nobody else|no other [\p{L}-]+) (?:can )?(?:guarantees?|promises?) ([^,;.!?]{1,120}?) (?:like|as|the way) (?:we|i|our team|our company) (?:can|do|does)(?:,? (?:okay|ok))?[.!]?$/iu;

export function exclusiveOutcome(text: string) {
  return exclusive.exec(text)?.[1]?.trim();
}
