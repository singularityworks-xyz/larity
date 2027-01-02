import type { SessionStatus } from "../../use-meeting-session-status";

interface Admission {
  meetingId: string;
  role: "host" | "participant";
  websocketUrl: string;
}
export function matchesAdmission(
  state: Partial<Admission> | null,
  status: SessionStatus,
  userId: string,
  endpoint: string
): state is Admission {
  if (
    !(state?.websocketUrl && state.meetingId) ||
    state.meetingId !== status.meetingId ||
    !(state.role === "host" || state.role === "participant") ||
    !["initializing", "active"].includes(status.status)
  ) {
    return false;
  }
  try {
    const url = new URL(state.websocketUrl);
    const query = url.searchParams;
    return (
      url.origin === new URL(endpoint).origin &&
      Boolean(query.get("ticket")) &&
      query.get("sessionId") === status.sessionId &&
      query.get("role") === state.role &&
      query.get("userId") === userId
    );
  } catch {
    return false;
  }
}
