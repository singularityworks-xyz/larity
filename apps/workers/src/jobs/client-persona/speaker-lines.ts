// Older transcripts contain display names only. Shared names, host speech
// and mentions must never update an external contact's profile.
export function speakerLines(content: unknown, memberId: string) {
  if (!(memberId && Array.isArray(content))) {
    return [];
  }
  return content.filter(
    (line): line is { speaker: string; text: string } =>
      line?.clientMemberId === memberId &&
      line.type === "EXTERNAL" &&
      line.channel === 1 &&
      typeof line.speaker === "string" &&
      !!line.speaker.trim() &&
      typeof line.text === "string" &&
      !!line.text.trim()
  );
}
