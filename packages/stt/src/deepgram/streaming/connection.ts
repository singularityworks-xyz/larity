import { publishSystemEvent } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { DEEPGRAM_CUE_ENDPOINTS } from "../../env";
import { publishLocalEvent } from "../../local-events";
import { createSttLogger } from "../../logger";
import { incrementCounter, recordHistogram } from "../../metrics";
import { replayFor, sessionAlertProfile } from "../../replay";
import type { SpeechEvidence, SttResult } from "../../types";
import { getDeepgramClient } from "../client";
import type {
  DeepgramWord,
  TranscriptAlternative,
  TranscriptResult,
} from "../types";
import {
  DEEPGRAM_KEEP_ALIVE_INTERVAL_MS,
  shouldSendKeepAlive,
  streamingOptions,
} from "./connect-policy";
import { CueEndpoint } from "./cue-endpoint";
import { SampleClock } from "./sample-clock";
import { speakerTurns } from "./speaker-turns";
import { SpeechEvidenceBuffer } from "./speech-evidence";
import { TranscriptAccumulator } from "./transcript-accumulator";

interface LiveConnection {
  close(): void;
  connect(): void;
  on(event: string, callback: (...args: unknown[]) => void): void;
  sendCloseStream?(message: { type: "CloseStream" }): void;
  sendFinalize?(message: { type: "Finalize" }): void;
  sendKeepAlive(message: { type: string }): void;
  sendMedia(message: ArrayBuffer | Blob | ArrayBufferView): void;
  waitForOpen(): Promise<unknown>;
}

const log = createSttLogger("dg-connection");

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeDiarizedSpeakers(words: DeepgramWord[] | undefined): string {
  if (!words?.length) {
    return "";
  }
  const seen = new Set<number>();
  for (const w of words) {
    if (typeof w.speaker === "number") {
      seen.add(w.speaker);
    }
  }
  if (seen.size === 0) {
    return "";
  }
  return [...seen].sort((a, b) => a - b).join(",");
}

export class DeepgramConnection {
  private connection: LiveConnection | null = null;
  private readonly sessionId: string;
  private readonly logicalChannel: number;
  private isConnected = false;
  private isConnecting = false;
  private readonly deliveries = new Set<Promise<void>>();
  private isClosed = false;
  private closePromise?: Promise<void>;
  private finishDrain?: () => void;
  private connectionStartTime = 0;
  private connectStartMs = 0;
  private streamStartServerTs = 0;

  /**
   * Per-socket-generation speech-time anchor bookkeeping.
   *
   * Deepgram `start` offsets are relative to the first audio byte received
   * on the CURRENT socket — they reset on every reconnect. The anchor must
   * therefore be re-derived per generation from server-side send/queue
   * timing (all in one clock, so no client clock-skew is involved):
   * - `genFirstEnqueueMs`: server time the first frame of the current
   *   unsent head was received (0 = none yet). Survives across `open`
   *   because dead-window frames belong to the new generation.
   * - `droppedBytesTotal`: every PCM byte dropped (queue cap) on this
   *   connection object, never reset. Feeds the stream-start path for the
   *   whole first generation (after a rebase the socket snapshot wins, so
   *   the running total is harmless there).
   * - Generation head (`genFirstEnqueueMs` + `droppedBytesCurrentGen`):
   *   describes the current unsent head; both reset whenever the queue
   *   fully drains. At the first sendMedia of a generation they are
   *   snapshotted into `genAnchorMs` (`first enqueue + dropped head
   *   duration − transit`) and the socket-local snapshot wins after any
   *   re-open (`anchorRebased`), when the client-derived stream anchor
   *   no longer applies.
   * - `transitEstimateMs`: one-way client→server transit captured once from
   *   the first generation (first enqueue minus stream start, clamped).
   */
  private genFirstEnqueueMs = 0;
  private droppedBytesCurrentGen = 0;
  private droppedBytesTotal = 0;
  private genAnchorMs = 0;
  private anchorRebased = false;
  private hasOpened = false;
  private transitEstimateMs = 0;
  private transitCaptured = false;

  private evidence?: SpeechEvidenceBuffer;
  private readonly transcript = new TranscriptAccumulator();

  private retryCount = 0;
  private retryState: "idle" | "backoff" | "exhausted" = "idle";
  private readonly maxRetries = 5;

  private lastAudioSendMs = 0;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private readonly baseDelay = 100;

  private samples = new SampleClock();
  private readonly pendingFrames: {
    pcm: Buffer;
    sequence?: number;
    capturedAtMs?: number;
  }[] = [];
  private static readonly MAX_PENDING_FRAMES = 64;
  // Eight seconds of 32 ms PCM at cold start. Keep the shorter reconnect backlog.
  private static readonly STARTUP_FRAMES = 256;

  /**
   * Monotonic generation of the live socket. Incremented every time the
   * current socket is abandoned (reconnect). Event handlers capture the
   * generation of their socket and ignore events from stale generations —
   * without this, an orphaned socket (e.g. one the SDK auto-reconnected
   * before P1.3, or events already in flight) can flip `isConnected` /
   * `isConnecting` under the live connection and corrupt relay state.
   */
  private connectionGeneration = 0;

  private cue?: CueEndpoint;
  private speakerBase = 0;
  private nextSpeaker = 0;

  reserveSpeakers(count: number) {
    if (
      this.hasOpened ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > 999
    ) {
      throw new Error("Invalid initial diarization offset");
    }
    this.nextSpeaker = Math.max(this.nextSpeaker, count);
  }

  constructor(
    sessionId: string,
    logicalChannel = 0,
    useCues = DEEPGRAM_CUE_ENDPOINTS,
    captureEvidence = sessionAlertProfile(sessionId).evidence
  ) {
    this.sessionId = sessionId;
    this.logicalChannel = logicalChannel;
    if (captureEvidence) {
      this.evidence = new SpeechEvidenceBuffer();
    }
    const commercial = sessionAlertProfile(sessionId).commercialCues;
    if (useCues || commercial) {
      this.cue = new CueEndpoint({ transitions: useCues, commercial });
    }
  }

  /**
   * Eagerly open the socket (fire-and-forget). Called when the session is
   * created so the TLS+WebSocket handshake overlaps the client's first
   * audio instead of serializing after it. Safe to call any number of
   * times; lazy connect in sendAudio remains as the fallback path.
   */
  preconnect(): void {
    if (this.isClosed || this.isConnected || this.isConnecting) {
      return;
    }
    log.info(`Eagerly connecting Deepgram for ${this.sessionId}`);
    this.connect().catch((error: unknown) => {
      log.error(error as Error, `Preconnect failed for ${this.sessionId}`);
    });
  }

  private async connect(): Promise<void> {
    if (
      this.isClosed ||
      this.isConnecting ||
      this.isConnected ||
      this.retryState !== "idle"
    ) {
      return;
    }

    this.isConnecting = true;
    this.connectStartMs = Date.now();
    const generation = this.connectionGeneration;

    try {
      const client = getDeepgramClient();
      const socket = await client.listen.v1.connect(
        streamingOptions(this.logicalChannel) as Parameters<
          typeof client.listen.v1.connect
        >[0]
      );
      if (this.isClosed && !this.finishDrain) {
        socket.close();
        return;
      }
      this.connection = socket;
      this.setupEventHandlers();
      this.connection.connect();
      await this.connection.waitForOpen();
    } catch (error) {
      if (generation !== this.connectionGeneration) {
        return;
      }
      log.error(
        error as Error,
        `Failed to create connection for ${this.sessionId}`
      );
      this.isConnecting = false;
      this.finishDrain?.();
      await this.reconnect();
    }
  }

  /**
   * Set up event handlers for the Deepgram connection.
   *
   * Handlers capture the socket reference and its generation. Events from a
   * previous generation (orphaned socket) are counted and ignored — they
   * must never mutate live connection state nor publish transcripts.
   */
  private setupEventHandlers(): void {
    const socket = this.connection;
    const generation = this.connectionGeneration;
    if (!socket) {
      return;
    }

    const isStale = (): boolean => generation !== this.connectionGeneration;

    const ignoreStale = (event: string): boolean => {
      if (isStale()) {
        incrementCounter("stt.orphan_events_total");
        log.warn(
          { generation, event },
          `Ignoring ${event} from orphaned Deepgram socket for ${this.sessionId}`
        );
        return true;
      }
      return false;
    };

    socket.on("open", () => {
      if (ignoreStale("open") || (this.isClosed && !this.finishDrain)) {
        try {
          socket.close();
        } catch {
          // Already dead; nothing to do.
        }
        return;
      }
      log.info(`Connection opened for ${this.sessionId}`);
      this.connectionStartTime = Date.now();
      if (this.connectStartMs > 0) {
        recordHistogram(
          "stt.deepgram_connect_ms",
          this.connectionStartTime - this.connectStartMs
        );
        this.connectStartMs = 0;
      }
      this.isConnected = true;
      this.isConnecting = false;
      this.retryCount = 0;
      this.startKeepAlive();
      // Fresh socket generation: Deepgram's `start` offsets reset, so the
      // client-derived stream anchor no longer describes this socket's
      // byte-0 and a new snapshot will be taken at its first send. Queued
      // (dead-window) frames and head drop counts are intentionally NOT
      // reset — they belong to the new generation and feed its snapshot.
      if (this.hasOpened) {
        this.anchorRebased = true;
      }
      this.hasOpened = true;
      // A reconnect gives the provider a new clustering space. Even a
      // partial on this socket must never adopt a previous speaker's name.
      this.speakerBase = this.nextSpeaker;
      this.genAnchorMs = 0;
      this.samples = new SampleClock();
      if (this.cue) {
        this.cue = this.cue.fresh();
      }
      this.flushPendingFrames();
      if (this.finishDrain) {
        this.requestCloseStream();
      }
    });

    socket.on("close", (event: unknown) => {
      if (ignoreStale("close")) {
        return;
      }
      const closeEvent = event as {
        code?: number;
        reason?: string;
        wasClean?: boolean;
      };
      log.info(
        { code: closeEvent?.code, reason: closeEvent?.reason },
        `Connection closed for ${this.sessionId}`
      );
      this.isConnected = false;
      this.isConnecting = false;
      this.cue?.revokeSilence();

      // Safety flush: a transient close must not discard intermediate finals
      // already accumulated for the in-flight utterance (no-op when empty).
      // Runs before the generation bump below so its anchor still refers to
      // this socket.
      this.flushAccumulatedFinal().catch((error: unknown) => {
        log.error(
          error as Error,
          `Error flushing accumulated on close for ${this.sessionId}`
        );
      });

      this.finishDrain?.();
      if (closeEvent?.code === 1011) {
        this.connection = null;
        this.connectionGeneration += 1;
        return;
      }
      if (!this.isClosed) {
        this.reconnect();
      }
    });

    socket.on("error", (error) => {
      if (ignoreStale("error")) {
        return;
      }
      log.error(error as Error, `Error for ${this.sessionId}`);
    });

    socket.on("message", (data: unknown) => {
      if ((this.isClosed && !this.finishDrain) || ignoreStale("message")) {
        return;
      }
      const result = data as
        | TranscriptResult
        | { type: "UtteranceEnd" | "Metadata" };
      if (result.type === "Results") {
        this.handleTranscript(result as TranscriptResult);
      } else if (result.type === "Metadata") {
        this.finishDrain?.();
      } else if (result.type === "UtteranceEnd") {
        log.info(`UtteranceEnd received for ${this.sessionId}`);
        this.flushAccumulatedFinal();
      }
    });
  }

  setAudioStreamStart(serverAudioStartTs: number): void {
    log.info(
      `Anchor TS set for ${this.sessionId}: ${serverAudioStartTs} (previously: ${this.streamStartServerTs})`
    );
    this.streamStartServerTs = serverAudioStartTs;
  }

  /**
   * Send audio buffer to Deepgram.
   *
   * Synchronous (P4.10): every frame is enqueued first (bounded FIFO,
   * arrival order preserved) and the queue is flushed whenever the socket
   * is open — so frames that arrive during the handshake are delivered in
   * order instead of dropped. The lazy connect is fire-and-forget; the
   * socket-open handler flushes what it queued (same pattern as the
   * close-handler reconnect). Connects eagerly (see preconnect) with lazy
   * connect as the fallback.
   *
   * Each live connection is mono (see dual-channel session on the server).
   */
  sendAudio(buffer: Buffer, sequence?: number, capturedAtMs?: number): void {
    if (this.isClosed) {
      return;
    }

    this.enqueueFrame(buffer, sequence, capturedAtMs);

    if (
      !(this.isConnected || this.isConnecting) &&
      this.retryState === "idle"
    ) {
      log.info(`Lazy connecting for ${this.sessionId} (first audio received)`);
      this.connect();
    }

    this.flushPendingFrames();
  }

  private enqueueFrame(
    buffer: Buffer,
    sequence?: number,
    capturedAtMs?: number
  ): void {
    if (this.genFirstEnqueueMs === 0) {
      this.genFirstEnqueueMs = Date.now();
    }
    const capacity = this.hasOpened
      ? DeepgramConnection.MAX_PENDING_FRAMES
      : DeepgramConnection.STARTUP_FRAMES;
    while (this.pendingFrames.length >= capacity) {
      const dropped = this.pendingFrames.shift();
      const droppedBytes = dropped?.pcm.length ?? 0;
      this.droppedBytesCurrentGen += droppedBytes;
      this.droppedBytesTotal += droppedBytes;
      incrementCounter("ingest.frames_dropped_connecting_total");
    }
    this.pendingFrames.push({ pcm: buffer, sequence, capturedAtMs });
  }

  private snapshotGenerationAnchor(): void {
    if (this.genAnchorMs !== 0) {
      return;
    }
    this.captureTransitEstimate();
    this.genAnchorMs =
      this.genFirstEnqueueMs +
      this.droppedBytesCurrentGen / 32 -
      this.transitEstimateMs;
    this.genFirstEnqueueMs = 0;
    this.droppedBytesCurrentGen = 0;
  }

  private captureTransitEstimate(): void {
    if (this.transitCaptured || this.streamStartServerTs <= 0) {
      return;
    }
    if (this.genFirstEnqueueMs > 0) {
      this.transitEstimateMs = Math.max(
        0,
        Math.min(2000, this.genFirstEnqueueMs - this.streamStartServerTs)
      );
      this.transitCaptured = true;
    }
  }

  private startKeepAlive(): void {
    if (this.keepAliveTimer || this.isClosed) {
      return;
    }
    this.keepAliveTimer = setInterval(() => {
      this.sendKeepAliveIfIdle();
    }, DEEPGRAM_KEEP_ALIVE_INTERVAL_MS);
    const unref = (this.keepAliveTimer as unknown as { unref?: () => void })
      .unref;
    if (typeof unref === "function") {
      unref.call(this.keepAliveTimer);
    }
  }

  private stopKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  /**
   * Send one KeepAlive frame when the socket is open and has carried no
   * audio for a full interval (P5.6). Failures are warn-and-continue —
   * keepalive must never break the audio path.
   */
  private sendKeepAliveIfIdle(nowMs: number = Date.now()): void {
    const socket = this.connection;
    if (
      !shouldSendKeepAlive(
        this.isConnected && !!socket,
        this.lastAudioSendMs,
        nowMs
      )
    ) {
      return;
    }
    try {
      socket?.sendKeepAlive({ type: "KeepAlive" });
    } catch (error) {
      log.warn(
        { err: error, sessionId: this.sessionId },
        "Deepgram KeepAlive send failed"
      );
    }
  }

  private flushPendingFrames(): void {
    if (!(this.isConnected && this.connection)) {
      return;
    }
    const socket = this.connection;
    while (this.pendingFrames.length > 0) {
      const frame = this.pendingFrames[0];
      if (!frame) {
        break;
      }
      try {
        this.snapshotGenerationAnchor();
        socket.sendMedia(DeepgramConnection.toByteView(frame.pcm));
        this.samples.sentFrame(
          frame.sequence,
          frame.pcm.length / 2,
          frame.capturedAtMs
        );
        this.lastAudioSendMs = Date.now();
      } catch (error) {
        // Keep the frame queued so a transient send failure loses no audio;
        // the next flush (or reconnect open) retries it in order.
        log.error(
          error as Error,
          `Failed to send queued audio for ${this.sessionId}`
        );
        break;
      }
      this.pendingFrames.shift();
      const action = this.cue?.sent(frame.pcm, frame.sequence);
      if (action === "request" && this.pendingFrames.length > 0) {
        this.cue?.takeRequest();
      }
      if (action && this.pendingFrames.length === 0) {
        if (action === "flush") {
          this.flushConfirmedCue().catch((error: unknown) => {
            log.error(
              error as Error,
              `Error flushing cue for ${this.sessionId}`
            );
          });
        } else {
          this.requestFinal();
        }
      }
    }
    if (this.pendingFrames.length === 0) {
      this.genFirstEnqueueMs = 0;
      this.droppedBytesCurrentGen = 0;
    }
  }

  /**
   * Zero-copy view of a queued frame for the Deepgram SDK (P4.10).
   * `buffer.buffer.slice(...)` copies; this shares the underlying memory
   * with the correct byte window (queued frames are often `subarray`
   * views, e.g. tag-stripped PCM).
   */
  private static toByteView(buffer: Buffer): Uint8Array {
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  private requestFinal() {
    const socket = this.connection;
    if (!(this.isConnected && socket?.sendFinalize)) {
      this.cue?.takeRequest();
      return;
    }
    try {
      socket.sendFinalize({ type: "Finalize" });
      incrementCounter("stt.cue_finalize_sent_total");
    } catch {
      // The audio was already accepted. Preserve normal endpointing and
      // never retry a media frame because an optional control frame failed.
      this.cue?.takeRequest();
      incrementCounter("stt.cue_finalize_failed_total");
    }
  }

  private publishPartial(
    transcript: string,
    alternative: TranscriptAlternative,
    start: number,
    duration: number
  ) {
    const diarizationIndex = this.computeDiarizationIndex(alternative);
    const partialText = this.transcript.partialText(
      transcript,
      diarizationIndex
    );
    if (this.cue?.partial(partialText, start + duration, diarizationIndex)) {
      this.requestFinal();
    }
    const range = this.samples.range(start, duration);
    const anchorBaseMs = this.captureAnchor();

    const sttResult: SttResult = {
      sessionId: this.sessionId,
      isFinal: false,
      transcript: partialText,
      confidence: Math.round((alternative.confidence || 0) * 100) / 100,
      diarizationIndex,
      channel: this.logicalChannel,
      ...range,
      ts: Date.now(),
      speechTimestamp:
        this.samples.captureTime(start) ?? anchorBaseMs + range.start * 1000,
      type: "stt_partial",
    };
    const diarizeSummary = log.isLevelEnabled("debug")
      ? summarizeDiarizedSpeakers(alternative.words)
      : "";
    log.debug(
      `Partial speech | session=${this.sessionId} ` +
        `capture_ch=${this.logicalChannel} ` +
        `dg_speaker=${diarizationIndex} dg_speakers=[${diarizeSummary}] ` +
        `speech_final=false partial conf=${(alternative.confidence || 0).toFixed(2)}`
    );
    return this.publishTranscript(sttResult);
  }

  private async handleTranscript(result: TranscriptResult): Promise<void> {
    const { is_final, channel, start, duration } = result;
    if (is_final) {
      this.cue?.revokeSilence();
    }
    const endpoint = result.speech_final || result.from_finalize;
    const alternative = channel?.alternatives?.[0];

    const transcript = alternative?.transcript?.trim();
    if (!(is_final || transcript)) {
      this.cue?.revise("");
    }
    const request =
      is_final && result.from_finalize ? this.cue?.takeRequest() : undefined;
    if (is_final || !transcript) {
      this.cue?.cancel();
    }
    if (is_final && result.from_finalize) {
      incrementCounter("stt.cue_finalize_received_total");
    }
    if (!(alternative && transcript)) {
      if (is_final && endpoint && !this.deferRequest(request)) {
        await this.flushAccumulatedFinal();
      }
      return;
    }

    if (!is_final) {
      return this.publishPartial(transcript, alternative, start, duration);
    }

    return this.acceptFinal(result, alternative, request);
  }

  private deferRequest(request: ReturnType<CueEndpoint["takeRequest"]>) {
    if (
      !request ||
      (!request.invalid &&
        this.transcript.matchesConfirmed(request.text, request.voice))
    ) {
      return false;
    }
    incrementCounter("stt.commercial_deferred_total");
    return true;
  }

  private async acceptFinal(
    result: TranscriptResult,
    alternative: TranscriptAlternative,
    request: ReturnType<CueEndpoint["takeRequest"]>
  ) {
    const { start, duration } = result;
    const endpoint = result.speech_final || result.from_finalize;
    const turns = speakerTurns(alternative, start, duration);
    const deliveries: Promise<void>[] = [];
    for (const [i, turn] of turns.entries()) {
      replayFor(this.sessionId)?.mark?.({
        stage: "confirmed",
        ch: this.logicalChannel,
        endSample: Math.round(
          this.samples.seconds(turn.start + turn.duration, true) * 16_000
        ),
      });
      const diarizationIndex = this.voiceIndex(turn.speaker);
      if (this.transcript.changesSpeaker(diarizationIndex)) {
        deliveries.push(this.flushAccumulatedFinal());
      }
      this.evidence?.append(turn.text, turn.words, this.samples);
      const accumulated = this.transcript.append({
        ...turn,
        diarizationIndex,
        confidence: alternative.confidence || 0,
      });
      if (i === turns.length - 1 && this.deferRequest(request)) {
        continue;
      }
      if (endpoint || i < turns.length - 1) {
        deliveries.push(this.flushAccumulatedFinal());
      } else if (
        this.cue?.confirmedFinal(
          accumulated,
          start + duration,
          diarizationIndex
        )
      ) {
        // The text is already provider-final. Do not wait for speech_final
        // when a fresh complete cue coincides with observed silence.
        deliveries.push(this.flushConfirmedCue());
      }
    }
    await Promise.all(deliveries);
  }

  private async publishTranscript(
    result: SttResult,
    evidence?: SpeechEvidence
  ): Promise<void> {
    const channel = result.isFinal
      ? redisKeys.meetingSttFinal(result.sessionId)
      : redisKeys.meetingSttPartial(result.sessionId);

    try {
      const delivery = publishLocalEvent(
        channel,
        JSON.stringify(result),
        evidence
      );
      this.deliveries.add(delivery);
      try {
        await delivery;
      } finally {
        this.deliveries.delete(delivery);
      }
    } catch (error) {
      log.error(
        error as Error,
        `Failed to publish transcript for ${this.sessionId}`
      );
    }
  }

  private flushConfirmedCue() {
    incrementCounter("stt.cue_buffered_final_total");
    return this.flushAccumulatedFinal(true);
  }

  private async flushAccumulatedFinal(cueFlush = false): Promise<void> {
    this.cue?.takeRequest();
    this.cue?.cancel();
    const segment = this.transcript.flush();
    if (!segment) {
      return;
    }
    const {
      text,
      confidence,
      start,
      diarizationIndex,
      duration: flushDuration,
      confirmationEnd,
    } = segment;

    const range = this.samples.range(start, flushDuration);
    replayFor(this.sessionId)?.mark?.({
      stage: "flush",
      ...(cueFlush ? { cueFlush: true as const } : {}),
      ch: this.logicalChannel,
      endSample: Math.round((range.start + range.duration) * 16_000),
    });
    const anchorBaseMs = this.captureAnchor();

    const sttResult: SttResult = {
      sessionId: this.sessionId,
      isFinal: true,
      transcript: text,
      confidence: Math.round(confidence * 100) / 100,
      diarizationIndex,
      channel: this.logicalChannel,
      ...range,
      ts: Date.now(),
      speechTimestamp:
        this.samples.captureTime(start) ?? anchorBaseMs + range.start * 1000,
      type: "stt_final",
    };

    log.info(
      `Utterance flush | session=${this.sessionId} ` +
        `capture_ch=${this.logicalChannel} ` +
        `dg_speaker=${diarizationIndex}`
    );
    this.recordAudioEndToFinal(
      anchorBaseMs,
      range.start,
      range.duration,
      this.samples.captureTime(start + flushDuration, true)
    );
    const evidence = this.evidence?.snapshot();
    if (evidence) {
      this.evidence = new SpeechEvidenceBuffer();
    }
    if (this.cue?.resumedPromise(text, confirmationEnd)) {
      incrementCounter("stt.commercial_resumed_total");
      await this.publishTranscript(sttResult, {
        ...(evidence ?? { complete: false, parts: [] }),
        resumedPromise: true,
      });
      return;
    }
    const silence =
      this.isConnected &&
      !this.isClosed &&
      !replayFor(this.sessionId)?.holdAmount
        ? this.cue?.silenceAfter(confirmationEnd, diarizationIndex)
        : undefined;
    await this.publishTranscript(
      sttResult,
      silence
        ? { ...(evidence ?? { complete: false, parts: [] }), silence }
        : evidence
    );
  }

  private captureAnchor() {
    if (this.samples.sequenced && this.streamStartServerTs > 0) {
      return this.streamStartServerTs;
    }
    return this.anchorBaseMs() - this.samples.seconds(0) * 1000;
  }

  private anchorBaseMs(): number {
    if (this.anchorRebased) {
      return this.genAnchorMs > 0 ? this.genAnchorMs : this.connectionStartTime;
    }
    if (this.streamStartServerTs > 0) {
      return this.streamStartServerTs + this.droppedBytesTotal / 32;
    }
    if (this.genAnchorMs > 0) {
      return this.genAnchorMs;
    }
    return this.connectionStartTime;
  }

  private recordAudioEndToFinal(
    anchorBaseMs: number,
    start: number,
    duration: number,
    capturedEndMs?: number
  ): void {
    if (!(anchorBaseMs > 0)) {
      return;
    }
    const delayMs =
      Date.now() - (capturedEndMs ?? anchorBaseMs + (start + duration) * 1000);
    if (Number.isFinite(delayMs) && delayMs >= 0) {
      recordHistogram("stt.audio_end_to_final_ms", delayMs);
    }
  }

  /**
   * Extract and compute the diarization index from a Deepgram transcript alternative,
   * offset by the logical channel to prevent collisions between mic (0-999) and sys
   * (1000-1999) speaker indices.
   */
  private computeDiarizationIndex(alternative: TranscriptAlternative): number {
    return this.voiceIndex(alternative.words?.[0]?.speaker ?? -1);
  }

  private voiceIndex(raw: number) {
    const index = this.speakerBase + raw;
    const channel = this.logicalChannel * 1000;
    if (!Number.isInteger(raw) || raw < 0 || index >= 999) {
      return channel + 999;
    }
    this.nextSpeaker = Math.max(this.nextSpeaker, index + 1);
    return channel + index;
  }

  private async reconnect(): Promise<void> {
    if (this.isClosed || this.retryState !== "idle") {
      return;
    }

    this.retryState = "backoff";
    const stale = this.connection;
    this.connection = null;
    this.connectionGeneration += 1;
    if (stale) {
      try {
        stale.close();
      } catch {
        // The old socket is already unavailable.
      }
    }

    if (this.retryCount >= this.maxRetries) {
      this.retryState = "exhausted";
      log.error(`Max retries exceeded for ${this.sessionId}`);
      publishSystemEvent(this.sessionId, {
        source: "deepgram",
        severity: "error",
        code: "DEEPGRAM_OFFLINE",
        message:
          "Speech-to-Text connection failed. Live transcription is offline.",
      }).catch(() => undefined);
      return;
    }

    const delay = Math.min(this.baseDelay * 2 ** this.retryCount, 30_000);
    this.retryCount++;
    incrementCounter("stt.reconnects_total");

    log.info(
      `Reconnecting ${this.sessionId} in ${delay}ms (attempt ${this.retryCount})`
    );

    publishSystemEvent(this.sessionId, {
      source: "deepgram",
      severity: "warning",
      code: "DEEPGRAM_RECONNECTING",
      message: `Speech-to-Text disconnected. Reconnecting... (attempt ${this.retryCount}/${this.maxRetries})`,
    }).catch(() => undefined);

    await sleep(delay);
    this.retryState = "idle";
    await this.connect();
  }

  private requestCloseStream(): void {
    const socket = this.connection;
    if (!socket?.sendCloseStream) {
      this.finishDrain?.();
      return;
    }
    try {
      socket.sendCloseStream({ type: "CloseStream" });
    } catch (error) {
      log.warn(
        { err: error, sessionId: this.sessionId },
        "Deepgram CloseStream failed"
      );
      this.finishDrain?.();
    }
  }

  close(): Promise<void> {
    this.closePromise ??= this.drainAndClose();
    return this.closePromise;
  }

  private async drainAndClose(): Promise<void> {
    // Stop accepting audio and reconnecting, but keep the current socket's
    // results until Deepgram acknowledges the tail with Metadata or close.
    this.isClosed = true;
    this.cue?.revokeSilence();
    this.stopKeepAlive();
    let finalizationTimedOut = false;
    if (this.isConnected || (this.isConnecting && this.pendingFrames.length)) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          finalizationTimedOut = true;
          incrementCounter("stt.close_stream_timeout_total");
          this.finishDrain?.();
        }, 3000);
        this.finishDrain = () => {
          clearTimeout(timeout);
          this.finishDrain = undefined;
          resolve();
        };
        if (this.isConnected) {
          this.flushPendingFrames();
          this.requestCloseStream();
        }
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled([...this.deliveries, this.flushAccumulatedFinal()]),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            log.warn(
              { sessionId: this.sessionId },
              "Speech delivery drain timed out"
            );
            resolve();
          }, 3000);
        }),
      ]);
    } catch (error) {
      log.error(
        error as Error,
        `Error flushing accumulated on close for ${this.sessionId}`
      );
    }

    clearTimeout(timer);
    if (
      this.droppedBytesTotal ||
      this.pendingFrames.length ||
      finalizationTimedOut
    ) {
      incrementCounter("stt.incomplete_stream_total");
      publishSystemEvent(this.sessionId, {
        source: "deepgram",
        severity: "warning",
        code: "DEEPGRAM_INCOMPLETE",
        message: "Some recorded audio may be missing from the transcript.",
      }).catch(() => undefined);
    }
    if (this.pendingFrames.length) {
      const lost = this.pendingFrames.splice(0);
      incrementCounter("stt.frames_dropped_drain_total", lost.length);
      log.warn(
        {
          sessionId: this.sessionId,
          channel: this.logicalChannel,
          frames: lost.length,
          firstSequence: lost[0]?.sequence,
          lastSequence: lost.at(-1)?.sequence,
        },
        "Speech-to-text closed with unsent audio"
      );
    }
    this.isConnected = false;
    this.isConnecting = false;

    if (this.connection) {
      try {
        this.connection.close();
      } catch (error) {
        log.error(
          error as Error,
          `Error closing connection for ${this.sessionId}`
        );
      }
      this.connection = null;
    }

    log.info(`Session ${this.sessionId} closed permanently`);
  }

  get connected(): boolean {
    return this.isConnected;
  }
}
