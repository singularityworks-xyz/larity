import { broadcast } from "../../sessions/session";

/** Forward local STT partials and finals to WebSocket clients. */
export function handleSttChannel(channel: string, message: string): boolean {
  const envelope = parseSttEnvelope(channel);
  if (!envelope) {
    return false;
  }
  broadcast(
    envelope.sessionId,
    message,
    envelope.type === "stt_partial" ? "partial" : "other"
  );
  return true;
}

export function parseSttEnvelope(channel: string): {
  sessionId: string;
  type: "stt_partial" | "stt_final";
} | null {
  if (!channel.startsWith("meeting.stt.")) {
    return null;
  }

  const parts = channel.split(".");
  if (parts[0] !== "meeting" || parts[1] !== "stt") {
    return null;
  }

  if (parts[2] === "partial" && parts.length >= 4) {
    const sessionId = parts.slice(3).join(".");
    return sessionId ? { sessionId, type: "stt_partial" } : null;
  }

  if (parts[2] === "final" && parts.length >= 4) {
    const sessionId = parts.slice(3).join(".");
    return sessionId ? { sessionId, type: "stt_final" } : null;
  }

  return null;
}
