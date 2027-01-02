// Old session-only keys have no owner. Never expose those notes to a different account.
export function notesKey(userId: string, meetingId: string) {
  return `larity.notes.v2.${JSON.stringify([userId, meetingId])}`;
}
