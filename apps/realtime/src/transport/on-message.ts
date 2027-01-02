import { sessionManager } from "@larity/stt";
import { recordHistogram } from "@larity/stt/metrics";
import { getRecording, recordingFailed } from "../audio/registry";
import { acceptsInput } from "../events/redis/participant-access";
import {
  publishParticipantRoleChange,
  publishVadSignal,
} from "../events/redis/publisher";
import { createRealtimeLogger } from "../logger";
import {
  acknowledgeAlert,
  isActiveConnection,
  updateLastFrameTs,
} from "../sessions/session";
import type { RealtimeSocket } from "./types";

const log = createRealtimeLogger("on-message");

function extractClientSendTs(
  payload: { clientSendTs?: number; ts?: number },
  fallback: number
): number {
  if (
    typeof payload.clientSendTs === "number" &&
    Number.isFinite(payload.clientSendTs)
  ) {
    return payload.clientSendTs;
  }
  if (typeof payload.ts === "number" && Number.isFinite(payload.ts)) {
    return payload.ts;
  }
  return fallback;
}

function handleVadMessage(
  type: "vad_speaking" | "vad_silence",
  clientSendTs: number,
  userId: string,
  sessionId: string,
  serverReceiveTs: number,
  role?: "host" | "participant"
): void {
  publishVadSignal({
    type,
    userId,
    sessionId,
    clientSendTs,
    serverReceiveTs,
    role,
  }).catch((err) => {
    log.error({ err, sessionId }, "Failed to publish VAD signal");
  });
}

function finishAudio(
  sessionId: string,
  nextSequence: unknown,
  complete: unknown
) {
  const item = getRecording(sessionId);
  if (!item) {
    return;
  }
  try {
    if (!item.timeline.finish(nextSequence, complete !== false)) {
      throw new Error("Invalid recording tail");
    }
    if (complete === false) {
      item.recording
        .flush()
        .catch((err) => recordingFailed(sessionId, item, err));
      return;
    }
    item.recording.finish(item.timeline.cursors);
  } catch (error) {
    recordingFailed(sessionId, item, error);
  }
}

function handleControlMessage(
  ws: RealtimeSocket,
  payload: {
    type: string;
    nextSequence?: unknown;
    complete?: boolean;
    clientSendTs?: number;
    ts?: number;
    clientTs?: number;
  },
  ts: number
): void {
  if (payload.type === "alert_ack" || payload.type === "alert_visible") {
    acknowledgeAlert(ws, payload);
    return;
  }
  const { userId, sessionId, role } = ws.data;
  if (payload.type === "audio_end" && role === "host") {
    finishAudio(sessionId, payload.nextSequence, payload.complete);
    return;
  }
  if (payload.type === "audio_stream_start") {
    if (role !== "host") {
      return;
    }
    const { clientTs, clientSendTs } = payload;
    if (
      Number.isFinite(clientTs) &&
      Number.isFinite(clientSendTs) &&
      Number.isFinite(ts)
    ) {
      const networkLatency = Math.max(
        0,
        Math.min(500, (ts - (clientSendTs ?? ts)) / 2)
      );
      const serverAudioStartTs = (clientTs ?? ts) + networkLatency;

      log.info(
        {
          sessionId,
          serverAudioStartTs,
          clientTs,
          clientSendTs,
          networkLatency,
        },
        "Syncing audio stream start with network-aware offset"
      );
      sessionManager.setAudioStreamStart(sessionId, serverAudioStartTs);
    }
    return;
  }

  // The host may keep sending audio while membership is being verified.
  // Speaker controls require an active grant, regardless of the payload.
  if (
    payload.type === "participant_role_change" &&
    role === "host" &&
    !ws.data.membershipCheck
  ) {
    const { speakerId, role: newRole } = payload as unknown as {
      speakerId: string;
      role: "TEAM" | "EXTERNAL";
    };
    if (
      typeof speakerId === "string" &&
      (newRole === "TEAM" || newRole === "EXTERNAL")
    ) {
      publishParticipantRoleChange(sessionId, {
        actorId: userId,
        orgId: ws.data.orgId,
        speakerId,
        role: newRole,
      }).catch((err) => {
        log.error(
          { err, sessionId },
          "Failed to publish participant role change"
        );
      });
    }
    return;
  }

  if (payload.type === "vad_speaking" || payload.type === "vad_silence") {
    handleVadMessage(
      payload.type as "vad_speaking" | "vad_silence",
      extractClientSendTs(payload, ts),
      userId,
      sessionId,
      ts,
      role
    );
  }
}

function handleBinaryFrame(
  message: Buffer | Uint8Array,
  sessionId: string,
  ts: number,
  sequence: number,
  capturedAtMs: number
): void {
  updateLastFrameTs(sessionId, ts);
  // P4.10: zero-copy view — `Buffer.from(u8)` copies, while
  // `Buffer.from(ab, offset, len)` shares the underlying memory.
  const frame = Buffer.isBuffer(message)
    ? message
    : Buffer.from(
        message.buffer as ArrayBuffer,
        message.byteOffset,
        message.byteLength
      );
  const recvTs = ts;
  try {
    sessionManager.sendAudio(sessionId, frame, sequence, capturedAtMs);
  } catch (err) {
    log.error({ err, sessionId }, "Failed to relay frame to Deepgram");
  }
  recordHistogram("ingest.frame_recv_to_deepgram_send_ms", Date.now() - recvTs);
}

export function onMessage(
  ws: RealtimeSocket,
  message: string | Buffer | Uint8Array | Record<string, unknown>
): void {
  const data = ws.data;
  const { sessionId, role, userId } = data;
  if (!(acceptsInput(data) && isActiveConnection(sessionId, userId, ws))) {
    return;
  }
  const ts = Date.now();

  if (
    typeof message === "object" &&
    message !== null &&
    !Buffer.isBuffer(message) &&
    !(message instanceof Uint8Array)
  ) {
    const payload = message as {
      type: string;
      clientSendTs?: number;
      ts?: number;
    };
    handleControlMessage(ws, payload, ts);
    return;
  }

  if (typeof message === "string") {
    try {
      handleControlMessage(ws, JSON.parse(message), ts);
    } catch {
      log.warn("Received invalid text frame, ignoring");
    }
    return;
  }

  if (role !== "host") {
    return;
  }

  if (message[0] === 128 || message[0] === 129) {
    handleSequencedAudio(ws, message, ts);
    return;
  }
  ws.close(1003, "Sequenced audio required");
}

function handleSequencedAudio(
  ws: RealtimeSocket,
  bytes: Uint8Array,
  ts: number
) {
  const { sessionId } = ws.data;
  const recorder = getRecording(sessionId);
  if (!recorder) {
    ws.close(1013, "Recording unavailable");
    return;
  }
  const packet = recorder.timeline.accept(bytes);
  if (!packet) {
    ws.close();
    return;
  }
  if (packet.kind === "audio") {
    try {
      recorder.recording.append(packet.channel, packet.sequence, packet.pcm);
    } catch (err) {
      recordingFailed(sessionId, recorder, err);
      return;
    }
    const tagged = Buffer.allocUnsafe(packet.pcm.byteLength + 1);
    tagged[0] = packet.channel;
    tagged.set(packet.pcm, 1);
    handleBinaryFrame(
      tagged,
      sessionId,
      ts,
      packet.sequence,
      packet.capturedAtMs
    );
  }
}
