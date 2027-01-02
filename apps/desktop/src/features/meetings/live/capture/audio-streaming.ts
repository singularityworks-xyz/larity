import {
  type Channel,
  decodeAudio,
  encodeAudio,
  frameBytes,
  headerBytes,
} from "@larity/contracts/audio";
import { WS_URL } from "../../../../lib/env";
import { createLogger } from "../../../../lib/logger";

export interface AudioStatusSnapshot {
  active: boolean;
  backend: string;
  error?: string | null;
  last_frame_ms?: [number | null, number | null];
  lost_samples?: [number, number];
  mixer_drops?: number;
  queue_depth?: number;
}

export interface RawAudioFrame {
  samples: Uint8Array;
  sequence?: number;
  tag: number;
  ts: number;
}

export interface AudioStreamingMetrics {
  framesDropped: number;
  framesSent: number;
  lastFrameTs: number;
}

export interface AudioStreamingOptions {
  backpressureThresholdBytes?: number;
  maxPendingFrames?: number;
  role?: "host" | "participant";
  userId?: string;
  userName?: string;
  wsBaseUrl?: string;
}

export type IncomingMessageType =
  | "utterance"
  | "topic"
  | "ledger"
  | "alert"
  | "participant_event"
  | "stt_partial"
  | "stt_final"
  | "meeting_processed"
  | "speaker_identity_guessed"
  | "system_event"
  | "unknown";

export type IncomingMessageHandler = (data: Record<string, unknown>) => void;

interface SendResult {
  dropped: boolean;
  sent: boolean;
}

const DEFAULT_WS_URL = WS_URL;
const DEFAULT_USER_ID = "desktop-host";
const DEFAULT_BACKPRESSURE_THRESHOLD = 64 * 1024;
// Two channels at 32 ms per frame, bounded to about 30 seconds.
const DEFAULT_MAX_PENDING_FRAMES = 1876;
const WS_AUDIO_TAG_MIC = 0;
const WS_AUDIO_TAG_SYS = 1;
const LEGACY_AUDIO_FRAME_TAG = WS_AUDIO_TAG_SYS;

export function buildRealtimeSocketUrl(
  wsBaseUrl: string,
  sessionId: string,
  userId: string,
  role: "host" | "participant",
  userName?: string
): string {
  const url = new URL(wsBaseUrl);
  url.searchParams.set("sessionId", sessionId);
  url.searchParams.set("userId", userId);
  url.searchParams.set("role", role);
  const normalizedName = userName?.trim();
  if (normalizedName) {
    url.searchParams.set("name", normalizedName);
  }
  return url.toString();
}

export function parseRawAudioFrame(buffer: ArrayBuffer): RawAudioFrame | null {
  if (buffer.byteLength < 9) {
    return null;
  }
  const packet = decodeAudio(new Uint8Array(buffer));
  if (packet) {
    return {
      samples: packet.pcm,
      tag: packet.channel,
      ts: packet.capturedAtMs,
      sequence: packet.sequence,
    };
  }
  const view = new DataView(buffer);
  const tag = view.getUint8(0);
  if (tag !== WS_AUDIO_TAG_MIC && tag !== WS_AUDIO_TAG_SYS) {
    return null;
  }
  const ts = Number(view.getBigUint64(1, true));
  return { samples: new Uint8Array(buffer, 9), tag, ts };
}

export function ensureTaggedAudioFrame(frameBytes: Uint8Array): Uint8Array {
  const maybeTag = frameBytes[0];
  const hasTag =
    frameBytes.length % 2 === 1 &&
    (maybeTag === WS_AUDIO_TAG_MIC || maybeTag === WS_AUDIO_TAG_SYS);

  if (hasTag) {
    return frameBytes;
  }

  const taggedFrame = new Uint8Array(frameBytes.length + 1);
  taggedFrame[0] = LEGACY_AUDIO_FRAME_TAG;
  taggedFrame.set(frameBytes, 1);
  return taggedFrame;
}

export function shouldDropFrame(
  bufferedAmount: number,
  thresholdBytes: number
): boolean {
  return bufferedAmount > thresholdBytes;
}

export class AudioStreamingClient {
  private socket: WebSocket | null = null;
  private readonly wsBaseUrl: string;
  private userId: string;
  private userName: string;
  private role: "host" | "participant";
  private readonly backpressureThresholdBytes: number;
  private readonly maxPendingFrames: number;
  private readonly pendingFrames: { data: Uint8Array; ts: number }[] = [];
  private readonly nextSequence: [number, number] = [0, 0];
  private readonly sentThrough: [number, number] = [0, 0];
  private readonly confirmed: [number, number] = [0, 0];
  private readonly captureBase: [number, number] = [0, 0];
  private readonly replay: {
    channel: Channel;
    sequence: number;
    data: Uint8Array;
    ts: number;
  }[] = [];
  private streamStarted = false;
  private incomplete = false;

  markIncomplete() {
    this.incomplete = true;
  }
  beginCapture() {
    this.captureBase[0] = this.nextSequence[0];
    this.captureBase[1] = this.nextSequence[1];
  }

  private resetAudio() {
    this.incomplete = false;
    this.nextSequence.fill(0);
    this.sentThrough.fill(0);
    this.confirmed.fill(0);
    this.metrics.framesDropped = 0;
    this.metrics.framesSent = 0;
    this.metrics.lastFrameTs = 0;
    this.lastWsRecvPerf = 0;
    this.captureBase.fill(0);
    this.reconnectAttempts = 0;
    this.warning = "";
    this.replay.length = 0;
    this.pendingFrames.length = 0;
    this.streamStarted = false;
  }

  private retainForReplay(data: Uint8Array, ts: number) {
    if (data.byteLength !== frameBytes + headerBytes) {
      return;
    }
    const packet = decodeAudio(data);
    if (!packet) {
      return;
    }
    this.sentThrough[packet.channel] = packet.sequence + 1;
    this.replay.push({
      data,
      ts,
      channel: packet.channel,
      sequence: packet.sequence,
    });
    if (this.replay.length > this.maxPendingFrames) {
      this.incomplete = true;
      this.replay.shift();
      this.metrics.framesDropped += 1;
      this.warning =
        "Recording confirmation is delayed. Some audio may be missing.";
    }
  }

  private acknowledge(channel: unknown, next: unknown) {
    if (
      (channel !== 0 && channel !== 1) ||
      typeof next !== "number" ||
      !Number.isSafeInteger(next) ||
      next <= this.confirmed[channel] ||
      next > this.sentThrough[channel]
    ) {
      return;
    }
    this.confirmed[channel] = next;
    // Compact once per batch, preserving the original interleaved send order.
    let kept = 0;
    for (const entry of this.replay) {
      if (entry.channel !== channel || entry.sequence >= next) {
        this.replay[kept++] = entry;
      }
    }
    this.replay.length = kept;
  }

  private readonly log = createLogger("audio-streaming");
  private readonly messageHandlers = new Map<
    IncomingMessageType | "*",
    Set<IncomingMessageHandler>
  >();

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private currentSessionId: string | null = null;
  private isExplicitlyDisconnected = false;
  private readonly maxReconnectAttempts = 10;
  private readonly baseReconnectDelayMs = 1000;
  private readonly maxReconnectDelayMs = 30_000;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly FLUSH_INTERVAL_MS = 50;

  private readonly metrics: AudioStreamingMetrics = {
    framesSent: 0,
    framesDropped: 0,
    lastFrameTs: 0,
  };

  private lastWsRecvPerf = 0;

  private warning = "";

  constructor(options: AudioStreamingOptions = {}) {
    this.wsBaseUrl = options.wsBaseUrl ?? DEFAULT_WS_URL;
    this.userId = sanitizeUserId(options.userId);
    this.userName = options.userName?.trim() ?? "";
    this.role = options.role ?? "host";
    this.backpressureThresholdBytes =
      options.backpressureThresholdBytes ?? DEFAULT_BACKPRESSURE_THRESHOLD;
    this.maxPendingFrames =
      options.maxPendingFrames ?? DEFAULT_MAX_PENDING_FRAMES;
  }

  connect(sessionId: string): void {
    const previousSessionId = this.currentSessionId;
    // A different session must never inherit the previous socket (P4.1):
    // close it without triggering reconnect and drop its queued frames so
    // audio from meeting A cannot be attributed to meeting B.
    if (previousSessionId && previousSessionId !== sessionId) {
      this.isExplicitlyDisconnected = true;
      const oldSocket = this.socket;
      this.socket = null;
      try {
        oldSocket?.close(1000, "session changed");
      } catch {
        // Already closed.
      }
      this.resetAudio();
    }

    this.currentSessionId = sessionId;
    this.isExplicitlyDisconnected = false;
    this.clearReconnectTimer();

    if (
      this.socket?.readyState === WebSocket.OPEN ||
      this.socket?.readyState === WebSocket.CONNECTING
    ) {
      this.log.info("Socket already open/connecting. Skipping connect.");
      return;
    }

    let url: string;
    try {
      url = buildRealtimeSocketUrl(
        this.wsBaseUrl,
        sessionId,
        this.userId,
        this.role,
        this.userName
      );
    } catch {
      this.warning =
        "Invalid websocket URL. Set a valid VITE_WS_URL like ws://127.0.0.1:9001.";
      return;
    }

    this.log.info("Connecting to", url.split("?")[0]);
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const handshake = setTimeout(() => {
      if (this.socket === ws && ws.readyState === WebSocket.CONNECTING) {
        this.socket = null;
        this.warning = "Realtime connection timed out. Reconnecting…";
        this.scheduleReconnect();
        ws.close();
      }
    }, 6000);

    ws.onopen = () => {
      clearTimeout(handshake);
      this.log.info("WebSocket connected");
      if (this.socket === ws) {
        this.warning = "";
        const stable = setTimeout(() => {
          if (this.socket === ws) {
            this.reconnectAttempts = 0;
          }
        }, 10_000);
        ws.addEventListener?.("close", () => clearTimeout(stable), {
          once: true,
        });
        if (this.currentSessionId) {
          this.flushPending(this.currentSessionId);
          this.ensureFlushTimer();
        }
      }
    };

    ws.onclose = (event) => {
      clearTimeout(handshake);
      this.log.info(`WebSocket closed (code: ${event.code})`);
      if (this.socket !== ws) {
        this.log.info("Ignoring close event from stale socket");
        return;
      }

      if (this.isExplicitlyDisconnected) {
        this.socket = null;
      } else {
        this.warning =
          "Realtime socket closed unexpectedly. Attempting to reconnect...";
        this.socket = null;
        this.sentThrough.fill(0);
        this.pendingFrames.unshift(...this.replay);
        this.replay.length = 0;
        if (this.trimPending()) {
          this.incomplete = true;
        }
        this.scheduleReconnect();
      }
    };

    ws.onerror = () => {
      this.log.error("WebSocket error");
      if (this.socket !== ws) {
        return;
      }

      this.warning =
        "Realtime connection error. Audio may not be streaming to server.";
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws || typeof event.data !== "string") {
        return;
      }

      this.lastWsRecvPerf = performance.now();

      let data: Record<string, unknown>;
      try {
        data = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }

      if (!data || typeof data !== "object") {
        return;
      }
      if (data.type === "audio_recorded") {
        this.acknowledge(data.channel, data.nextSequence);
        return;
      }
      const type = detectIncomingMessageType(data);
      const handlers = this.messageHandlers.get(type);
      if (handlers) {
        for (const handler of handlers) {
          handler(data);
        }
      }

      const allHandlers = this.messageHandlers.get("*");
      if (allHandlers) {
        for (const handler of allHandlers) {
          handler(data);
        }
      }
    };

    this.socket = ws;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.isExplicitlyDisconnected || !this.currentSessionId) {
      return;
    }

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.log.error("Max reconnection attempts reached. Giving up.");
      this.warning = "Connection lost. Please refresh the page or try again.";
      return;
    }

    const delay = Math.min(
      this.baseReconnectDelayMs * 2 ** this.reconnectAttempts +
        Math.random() * 1000,
      this.maxReconnectDelayMs
    );

    this.log.info(
      `Scheduling reconnect in ${Math.round(delay)}ms (attempt ${this.reconnectAttempts + 1}/${this.maxReconnectAttempts})`
    );

    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectAttempts++;
      if (this.currentSessionId && !this.isExplicitlyDisconnected) {
        this.connect(this.currentSessionId);
      }
    }, delay);
  }

  setIdentity(
    userId: string,
    role: "host" | "participant" = "host",
    userName?: string
  ): void {
    this.userId = sanitizeUserId(userId);
    this.role = role;
    if (userName !== undefined) {
      this.userName = userName;
    }
  }

  async drain(timeoutMs = 3000) {
    const deadline = performance.now() + timeoutMs;
    while (this.currentSessionId && performance.now() < deadline) {
      this.flushPending(this.currentSessionId);
      if (
        this.socket?.readyState === WebSocket.OPEN &&
        this.pendingFrames.length === 0 &&
        !this.socket.bufferedAmount
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const complete =
      this.pendingFrames.length === 0 &&
      this.socket?.readyState === WebSocket.OPEN &&
      !this.socket.bufferedAmount;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(
        JSON.stringify({
          type: "audio_end",
          nextSequence: this.nextSequence,
          complete: complete && !this.incomplete,
        })
      );
    }
    while (complete && this.replay.length && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (
      this.incomplete ||
      !complete ||
      this.replay.length ||
      this.pendingFrames.length
    ) {
      this.warning =
        "Audio could not finish uploading. The meeting may be incomplete.";
    }
    return (
      !this.incomplete &&
      complete &&
      !this.replay.length &&
      !this.pendingFrames.length
    );
  }

  disconnect(): void {
    this.isExplicitlyDisconnected = true;
    this.currentSessionId = null;
    this.clearReconnectTimer();
    this.clearFlushTimer();
    this.resetAudio();

    if (this.socket) {
      this.log.info("Disconnecting WebSocket");
      this.socket.close(1000, "Client disconnected");
      this.socket = null;
    }
    this.streamStarted = false;
  }

  getMetrics() {
    return {
      ...this.metrics,
      pending: this.pendingFrames.length,
      unconfirmed: this.replay.length,
      confirmed: [...this.confirmed],
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  getLastWsRecvPerf(): number {
    return this.lastWsRecvPerf;
  }

  getWarning(): string {
    if (this.incomplete) {
      return "Recording is incomplete. Audio gaps cannot be recovered by reconnecting.";
    }
    return this.warning;
  }

  clearWarning(): void {
    this.warning = "";
  }

  subscribe(
    type: IncomingMessageType | "*",
    handler: IncomingMessageHandler
  ): () => void {
    let handlers = this.messageHandlers.get(type);
    if (!handlers) {
      handlers = new Set();
      this.messageHandlers.set(type, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  }

  handleRawAudioFrame(frame: RawAudioFrame, sessionId: string): SendResult {
    // Frames from a stale Tauri Channel (previous meeting) must never reach
    // the current session's socket. Before any connect, there is no current
    // session and the normal unavailable-socket path applies.
    if (this.currentSessionId !== null && sessionId !== this.currentSessionId) {
      return { sent: false, dropped: false };
    }
    this.metrics.lastFrameTs = frame.ts;

    if (
      !this.isSocketAvailable() &&
      (!this.currentSessionId || this.isExplicitlyDisconnected)
    ) {
      this.metrics.framesDropped += 1;
      this.warning =
        "Realtime socket is not connected. Frames are being dropped.";
      return { sent: false, dropped: true };
    }

    if (frame.tag !== 0 && frame.tag !== 1) {
      return { dropped: true, sent: false };
    }
    const frameBytes = this.packet(frame, frame.tag);
    if (!frameBytes) {
      return { dropped: true, sent: false };
    }
    this.pendingFrames.push({ data: frameBytes, ts: frame.ts });

    const dropped = this.trimPending();
    if (dropped) {
      this.incomplete = true;
    }
    const sent = this.flushPending(sessionId);
    this.ensureFlushTimer();

    this.updateWarning(sent, dropped);

    return { sent, dropped };
  }

  private ensureFlushTimer(): void {
    if (this.flushTimer !== null || this.pendingFrames.length === 0) {
      return;
    }
    this.flushTimer = setInterval(() => {
      if (this.currentSessionId) {
        this.flushPending(this.currentSessionId);
      }
      if (this.pendingFrames.length === 0) {
        this.clearFlushTimer();
      }
    }, AudioStreamingClient.FLUSH_INTERVAL_MS);
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private isSocketAvailable(): boolean {
    return (
      !!this.socket &&
      this.socket.readyState !== WebSocket.CLOSED &&
      this.socket.readyState !== WebSocket.CLOSING
    );
  }

  private packet(frame: RawAudioFrame, channel: Channel) {
    if (frame.samples.length !== frameBytes) {
      if (frame.sequence !== undefined) {
        return null;
      }
      const tagged = new Uint8Array(frame.samples.length + 1);
      tagged[0] = channel;
      tagged.set(frame.samples, 1);
      return tagged;
    }
    const sequence =
      frame.sequence === undefined
        ? this.nextSequence[channel]
        : this.captureBase[channel] + frame.sequence;
    const skipped = sequence - this.nextSequence[channel];
    if (skipped < 0) {
      return null;
    }
    if (skipped > 0) {
      this.incomplete = true;
    }
    this.metrics.framesDropped += skipped;
    this.nextSequence[channel] = sequence + 1;
    return encodeAudio(channel, sequence, frame.ts, frame.samples);
  }

  private trimPending() {
    const excess = this.pendingFrames.length - this.maxPendingFrames;
    if (excess <= 0) {
      return false;
    }
    this.pendingFrames.splice(0, excess);
    this.metrics.framesDropped += excess;
    this.warning =
      "Audio recovery buffer exhausted. Recording may contain gaps.";
    return true;
  }

  private flushPending(sessionId: string): boolean {
    let sent = false;
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return sent;
    }

    while (
      this.pendingFrames.length > 0 &&
      !shouldDropFrame(
        this.socket.bufferedAmount,
        this.backpressureThresholdBytes
      )
    ) {
      const nextFrame = this.pendingFrames.shift();
      if (!nextFrame) {
        break;
      }

      if (!this.streamStarted) {
        this.sendStreamStart(sessionId, nextFrame.ts);
      }

      this.socket.send(nextFrame.data as BufferSource);
      this.retainForReplay(nextFrame.data, nextFrame.ts);
      this.metrics.framesSent += 1;
      sent = true;
    }
    return sent;
  }

  private sendStreamStart(sessionId: string, clientTs: number): void {
    this.socket?.send(
      JSON.stringify({
        type: "audio_stream_start",
        sessionId,
        userId: this.userId,
        clientTs,
        clientSendTs: Date.now(),
      })
    );
    this.streamStarted = true;
  }

  private updateWarning(sent: boolean, dropped: boolean): void {
    if (sent && this.warning !== "") {
      this.warning = "";
      return;
    }

    if (
      !dropped &&
      this.socket?.readyState === WebSocket.OPEN &&
      this.pendingFrames.length > 0 &&
      shouldDropFrame(
        this.socket.bufferedAmount,
        this.backpressureThresholdBytes
      )
    ) {
      this.warning = "Upload congested. Buffering audio for recovery.";
    }
  }

  sendVadSignal(type: "vad_speaking" | "vad_silence", sessionId: string): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    this.socket.send(
      JSON.stringify({
        type,
        sessionId,
        userId: this.userId,
        clientSendTs: Date.now(),
      })
    );
  }

  changeParticipantRole(
    sessionId: string,
    speakerId: string,
    role: "TEAM" | "EXTERNAL"
  ): boolean {
    if (
      this.role !== "host" ||
      !this.socket ||
      this.socket.readyState !== WebSocket.OPEN
    ) {
      return false;
    }

    this.socket.send(
      JSON.stringify({
        type: "participant_role_change",
        sessionId,
        speakerId,
        role,
        clientSendTs: Date.now(),
      })
    );
    return true;
  }
}

function detectIncomingMessageType(
  data: Record<string, unknown>
): IncomingMessageType {
  const dataType = data.type;
  if (dataType === "SPEAKER_IDENTITY_GUESSED") {
    return "speaker_identity_guessed";
  }
  if (dataType === "stt_partial") {
    return "stt_partial";
  }
  if (dataType === "stt_final") {
    return "stt_final";
  }
  if (dataType === "system_event") {
    return "system_event";
  }
  if (dataType === "meeting_processed") {
    return "meeting_processed";
  }
  if (dataType === "alert") {
    return "alert";
  }
  if (
    typeof dataType === "string" &&
    (dataType === "insert" || dataType === "status_change")
  ) {
    return "ledger";
  }
  if (dataType === "utterance_topic") {
    return "topic";
  }
  if (typeof data.utteranceId === "string") {
    return "utterance";
  }
  if (
    typeof data.alertType === "string" ||
    typeof data.level === "string" ||
    (typeof data.category === "string" && typeof data.severity === "string")
  ) {
    return "alert";
  }
  if (typeof data.topicId === "string") {
    return "topic";
  }
  if (
    dataType === "participant_joined" ||
    dataType === "participant_left" ||
    dataType === "participant_list"
  ) {
    return "participant_event";
  }
  return "unknown";
}

function sanitizeUserId(userId: string | undefined): string {
  const value = userId?.trim();
  return value ? value : DEFAULT_USER_ID;
}
