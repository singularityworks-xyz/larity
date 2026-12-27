import { hostReconnectWindowMs } from "@larity/contracts/audio";
import type { RealtimeSocket } from "./types";

const pending = new Map<string, ReturnType<typeof setTimeout>>();
export function resumeHost(sessionId: string) {
  const timer = pending.get(sessionId);
  if (!timer) {
    return false;
  }
  clearTimeout(timer);
  pending.delete(sessionId);
  return true;
}

export function waitForHost(ws: RealtimeSocket, close: () => void) {
  const { sessionId } = ws.data;
  resumeHost(sessionId);
  const timer = setTimeout(() => {
    if (pending.get(sessionId) === timer) {
      pending.delete(sessionId);
      close();
    }
  }, hostReconnectWindowMs);
  pending.set(sessionId, timer);
}
