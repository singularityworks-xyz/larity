import type { SpeechEvidence, SttResult } from "@larity/stt";
import { beginReplayWait, sessionAlertProfile } from "@larity/stt/replay";
import { recordHistogram } from "../../analysis/metrics";
import type { Tier2TopicDelta } from "../../analysis/types";
import {
  EMBER_ENABLED,
  MERGE_GROUPING_MS,
  MERGE_PUBLISH_GAP_MS,
  SPECULATIVE_ENABLED,
} from "../../env";
import { topicChannel, utteranceChannel } from "../../events/channels";
import { createMeetingModeLogger } from "../../logger";
import { GoogleGenAIEmbedder } from "../../topic/embedder";
import {
  TopicManager,
  type TopicManagerOptions,
  type TopicPublisher,
} from "../../topic/manager";
import { isEcho } from "../echo";
import { ContactNames } from "../speakers/contact-names";
import type { SpeakerIdentifier } from "../speakers/identifier";
import { withoutRevokedIdentity } from "../speakers/mappings";
import { continuesPending, endpointWindow, maxWindowMs } from "./endpoint";
import { UtteranceMerger } from "./merger";
import { RingBuffer } from "./ring-buffer";
import { attachSource, sourceFor, speechSource } from "./source";
import {
  createDisputedSpeaker,
  createUnidentifiedSpeaker,
  type Utterance,
} from "./types";

const log = createMeetingModeLogger("utterance-finalizer");

const PERF = {
  now: () => performance.now(),
};

export interface UtterancePublisher extends TopicPublisher {
  hset(key: string, field: string, value: string): Promise<number>;
  publish(channel: string, message: string): Promise<number>;
}

type UtteranceEmbedder = Pick<GoogleGenAIEmbedder, "embed">;
type UtteranceTopicManager = Pick<
  TopicManager,
  "applyTier2TopicDelta" | "assignTopic" | "closeSession" | "getTopics"
>;

export type RetroactiveUpdateHandler = (
  utterance: Utterance,
  oldSpeakerType: string
) => Promise<void>;

export interface UtterancePublishOptions {
  republish?: "reidentified" | "role_change" | "echo" | "qualification";
}

export type UtterancePublishedHandler = (
  utterance: Utterance,
  options?: UtterancePublishOptions
) => Promise<void>;

export class UtteranceFinalizer {
  private readonly contacts = new ContactNames();
  private readonly profile: (sessionId: string) => { commercialCues: boolean };
  private readonly adaptive: boolean;
  private readonly prefetchEmbedding: boolean;
  private readonly previews = new Map<
    string,
    { text: string; embedding: Promise<number[] | undefined> }
  >();
  private readonly mergerGroupingMs: number;
  private readonly mergerPublishGapMs: number;
  private readonly enrichment = new Map<
    string,
    { tail: Promise<void>; pending: number }
  >();
  private readonly mergers = new Map<string, UtteranceMerger>();
  private readonly sequences = new Map<string, number>();
  private readonly publisher: UtterancePublisher;
  private readonly ringBuffers = new Map<string, RingBuffer>();
  private readonly speakerIdentifiers = new Map<string, SpeakerIdentifier>();
  private readonly retroactiveHandlers: RetroactiveUpdateHandler[] = [];
  private readonly publishedHandlers: UtterancePublishedHandler[] = [];
  private readonly topicManager: UtteranceTopicManager;
  private readonly embedder: UtteranceEmbedder;
  private readonly mergerFlushTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  private readonly publishedHandlerInflight = new Map<
    string,
    Set<Promise<unknown>>
  >();

  private readonly persist?: (turn: Utterance) => Promise<void>;
  private readonly generation?: (sessionId: string) => number;
  private readonly writeFailures = new Map<string, Error>();
  private readonly processChains = new Map<string, Promise<unknown>>();

  private readonly publishTrack = new Map<
    string,
    { finalizeStartPerf: number; sttTs: number }
  >();

  constructor(
    publisher: UtterancePublisher,
    options: {
      adaptive?: boolean;
      prefetchEmbedding?: boolean;
      persist?: (turn: Utterance) => Promise<void>;
      generation?: (sessionId: string) => number;
      topicManager?: TopicManagerOptions;
      mergerGroupingMs?: number;
      mergerPublishGapMs?: number;
      mergerGapMs?: number;
      dependencies?: {
        profile?: (sessionId: string) => { commercialCues: boolean };
        embedder?: UtteranceEmbedder;
        topicManager?: UtteranceTopicManager;
      };
    } = {}
  ) {
    this.publisher = publisher;
    this.profile = options.dependencies?.profile ?? sessionAlertProfile;
    this.adaptive = options.adaptive ?? EMBER_ENABLED;
    this.prefetchEmbedding =
      options.prefetchEmbedding ?? (EMBER_ENABLED && SPECULATIVE_ENABLED);
    this.persist = options.persist;
    this.generation = options.generation;
    const legacyBoth = options.mergerGapMs;
    this.mergerGroupingMs =
      options.mergerGroupingMs ?? legacyBoth ?? MERGE_GROUPING_MS;
    this.mergerPublishGapMs =
      options.mergerPublishGapMs ?? legacyBoth ?? MERGE_PUBLISH_GAP_MS;
    this.topicManager =
      options.dependencies?.topicManager ??
      new TopicManager(publisher, options.topicManager);
    this.embedder = options.dependencies?.embedder ?? new GoogleGenAIEmbedder();
  }

  registerSpeakerIdentifier(
    sessionId: string,
    identifier: SpeakerIdentifier
  ): void {
    this.speakerIdentifiers.set(sessionId, identifier);
  }

  speakerForAnalysis(turn: Pick<Utterance, "sessionId" | "speaker">) {
    const identifier = this.speakerIdentifiers.get(turn.sessionId);
    if (!identifier) {
      return;
    }
    return withoutRevokedIdentity(turn.speaker, (index) =>
      identifier.getSpeakerMapping(index)
    );
  }

  onRetroactiveUpdate(handler: RetroactiveUpdateHandler): void {
    this.retroactiveHandlers.push(handler);
  }

  onUtterancePublished(handler: UtterancePublishedHandler): void {
    this.publishedHandlers.push(handler);
  }

  processRetroactiveIdentification(
    sessionId: string,
    diarizationIndex: number,
    newSpeaker: Utterance["speaker"]
  ) {
    return this.correctSpeaker(
      sessionId,
      `spk_${diarizationIndex}`,
      newSpeaker,
      "reidentified"
    );
  }

  processRetroactiveRoleChange(
    sessionId: string,
    speakerId: string,
    newSpeaker: Utterance["speaker"] | Utterance["speaker"][]
  ) {
    const single =
      Array.isArray(newSpeaker) && newSpeaker.length === 1
        ? newSpeaker[0]
        : undefined;
    return this.correctSpeaker(
      sessionId,
      speakerId,
      single?.speakerId === speakerId ? single : newSpeaker,
      "role_change"
    );
  }

  private correctSpeaker(
    sessionId: string,
    speakerId: string,
    requested: Utterance["speaker"] | Utterance["speaker"][],
    republish: NonNullable<UtterancePublishOptions["republish"]>
  ) {
    return this.enqueue(sessionId, async () => {
      const turns =
        this.ringBuffers.get(sessionId)?.getBySpeakerId(speakerId) ?? [];
      const updates = Array.isArray(requested)
        ? turns.map((turn) => ({
            turn,
            speaker: detachedVoice(turn, requested),
          }))
        : this.contacts.reidentify(sessionId, turns, requested);
      for (const { turn, speaker } of updates) {
        const old = turn.speaker;
        if (
          old.nameDisputed === speaker.nameDisputed &&
          old.type === speaker.type &&
          old.userId === speaker.userId &&
          old.name === speaker.name &&
          old.speakerId === speaker.speakerId &&
          old.confidence > 0 === speaker.confidence > 0
        ) {
          continue;
        }
        turn.speaker = { ...speaker };
        if (this.mergers.get(sessionId)?.peekPending() === turn) {
          continue;
        }
        await this.publishUtterance(turn, { republish });
        for (const handler of this.retroactiveHandlers) {
          await handler(turn, old.type);
        }
      }
    });
  }

  async process(result: SttResult, evidence?: SpeechEvidence) {
    if (!result.isFinal) {
      const merger = this.mergers.get(result.sessionId);
      const pending = merger?.peekPending();
      if (
        this.adaptive &&
        pending &&
        continuesPending(pending, result, merger?.commercial)
      ) {
        this.scheduleMergerGapFlush(result.sessionId, maxWindowMs);
      }

      if (
        this.prefetchEmbedding &&
        !this.previews.has(result.sessionId) &&
        ENDS_WITH_PUNCTUATION.test(result.transcript.trim())
      ) {
        const text = normalizePunctuation(result.transcript);
        this.previews.set(result.sessionId, {
          text,
          embedding: this.embedder.embed(text).catch(() => undefined),
        });
      }
      return;
    }
    await this.enqueue(result.sessionId, () =>
      this.processFinal(result.sessionId, result, evidence)
    );
  }

  private enqueue(sessionId: string, work: () => Promise<void>) {
    const previous = this.processChains.get(sessionId) ?? Promise.resolve();
    const next = previous.then(work);
    this.processChains.set(
      sessionId,
      next.catch((err: unknown) =>
        log.error({ err, sessionId }, "Transcript operation failed")
      )
    );
    return next;
  }

  private async processFinal(
    sessionId: string,
    result: SttResult,
    evidence?: SpeechEvidence
  ): Promise<void> {
    const finalized = {
      text: result.transcript,
      confidence: result.confidence,
      duration: result.duration,
      startOffset: result.start,
      timestamp: result.ts,
    };
    if (!finalized.text.trim()) {
      return;
    }

    const normalizedText = normalizePunctuation(finalized.text);

    const wordCount = countWords(normalizedText);

    const finalizeStart = PERF.now();

    const speaker = this.contacts.observe(
      sessionId,
      this.resolveSpeaker(
        sessionId,
        result.diarizationIndex,
        result.speechTimestamp
      ),
      normalizedText
    );

    const echo = this.ringBuffers
      .get(sessionId)
      ?.getRecent(10)
      .findLast(
        (other) =>
          other.channel !== result.channel &&
          isEcho(
            {
              text: normalizedText,
              timestamp: result.speechTimestamp / 1000,
              duration: result.duration,
            },
            { ...other, timestamp: other.timestamp / 1000 }
          )
      );
    if (echo) {
      if (result.channel === 1) {
        Object.assign(echo, {
          channel: 1,
          speaker,
          timestamp: result.speechTimestamp,
          startOffset: result.start,
          duration: result.duration,
          confidenceScore: result.confidence,
        });
        attachSource(echo, result, evidence);
        if (this.mergers.get(sessionId)?.peekPending() === echo) {
          this.scheduleFinal(result, wordCount, evidence, true);
        } else {
          await this.publishUtterance(echo, { republish: "echo" });
        }
      }
      return;
    }
    const utterance: Utterance = {
      channel: result.channel,
      utteranceId: this.generateUtteranceId(sessionId),
      sessionId,
      speaker,
      text: normalizedText,
      timestamp: result.speechTimestamp,
      confidenceScore: finalized.confidence,
      startOffset: finalized.startOffset,
      duration: finalized.duration,
      wordCount,
      mergedCount: 1,
    };

    attachSource(utterance, result, evidence);
    this.publishTrack.set(utterance.utteranceId, {
      finalizeStartPerf: finalizeStart,
      sttTs: result.ts,
    });

    // P2.1: push to the merger and publish BEFORE topic assignment — the
    // transcript must not wait on the embedding round trip.
    const merger = this.getOrCreateMerger(sessionId);
    const latest = this.ringBuffers.get(sessionId)?.getRecent(1).at(0);
    const qualified = latest && merger.qualifyPublished(latest, utterance);
    if (qualified) {
      this.publishTrack.delete(utterance.utteranceId);
      await this.publishUtterance(qualified, { republish: "qualification" });
      return;
    }
    const toPublish = merger.push(utterance);

    const pendingAfterPush = merger.peekPending();
    const mergedAway =
      !toPublish &&
      !!pendingAfterPush &&
      pendingAfterPush.utteranceId !== utterance.utteranceId;
    if (mergedAway) {
      this.publishTrack.delete(utterance.utteranceId);
    }

    this.scheduleFinal(result, wordCount, evidence);

    let ringBuffer = this.ringBuffers.get(sessionId);
    if (!ringBuffer) {
      ringBuffer = new RingBuffer({ maxSize: 100, maxAgeMs: 120_000 });
      this.ringBuffers.set(sessionId, ringBuffer);
    }
    ringBuffer.push(pendingAfterPush ?? utterance);

    try {
      if (toPublish) {
        await this.publishUtterance(toPublish);
      }
    } finally {
      if (pendingAfterPush) {
        this.prefetchFinalEmbedding(pendingAfterPush);
      }
    }
  }

  private prefetchFinalEmbedding(utterance: Utterance) {
    const { sessionId } = utterance;
    if (
      utterance.embeddingPromise ||
      (this.enrichment.get(sessionId)?.pending ?? 0) >= 32
    ) {
      return;
    }
    const _embedWallStart = PERF.now();
    const preview = this.previews.get(sessionId);
    this.previews.delete(sessionId);
    const embedOutcome =
      preview?.text === utterance.text
        ? preview.embedding.then(
            (vector) => vector ?? this.embedder.embed(utterance.text)
          )
        : this.embedder.embed(utterance.text);
    embedOutcome.then(
      () =>
        recordHistogram(
          "finalizer.embed_wait_ms",
          PERF.now() - _embedWallStart
        ),
      () =>
        recordHistogram("finalizer.embed_wait_ms", PERF.now() - _embedWallStart)
    );
    utterance.embeddingPromise = embedOutcome.catch((error): undefined => {
      log.warn(
        { err: error, utteranceId: utterance.utteranceId },
        "Failed to generate embedding for utterance"
      );
      return;
    });
  }

  private enqueueTopic(utterance: Utterance) {
    const { sessionId } = utterance;
    const queue = this.enrichment.get(sessionId) ?? {
      tail: Promise.resolve(),
      pending: 0,
    };
    if (queue.pending >= 32) {
      log.warn({ sessionId }, "Skipping topic enrichment while backlog drains");
      return;
    }
    this.prefetchFinalEmbedding(utterance);

    queue.pending++;
    queue.tail = queue.tail
      .then(async () => {
        await utterance.embeddingPromise;
        if (this.enrichment.get(sessionId) !== queue) {
          return;
        }
        const topicId = await this.topicManager.assignTopic(utterance);
        if (this.enrichment.get(sessionId) !== queue) {
          return;
        }
        utterance.topicId = topicId;
        if (this.ringBuffers.get(sessionId)?.getAll().includes(utterance)) {
          await this.publishTopicDelta(
            sessionId,
            utterance.utteranceId,
            topicId
          );
        }
      })
      .catch((error: unknown) =>
        log.warn({ err: error, sessionId }, "Topic enrichment failed")
      )
      .finally(() => {
        utterance.embeddingPromise = undefined;
        queue.pending--;
        if (!queue.pending && this.enrichment.get(sessionId) === queue) {
          this.enrichment.delete(sessionId);
        }
      });
    this.enrichment.set(sessionId, queue);
  }

  getRingBuffer(sessionId: string): RingBuffer | undefined {
    return this.ringBuffers.get(sessionId);
  }

  getRecentSameSpeakerText(
    sessionId: string,
    speakerId: string,
    currentUtteranceId?: string,
    limit = 3
  ): string[] {
    const ringBuffer = this.ringBuffers.get(sessionId);
    if (!ringBuffer) {
      return [];
    }

    return this.getRecentUtterancesChronological(sessionId, {
      excludeUtteranceId: currentUtteranceId,
      limit: 100,
    })
      .filter((u) => u.speaker.speakerId === speakerId)
      .slice(-limit)
      .map((u) => u.text);
  }

  getRecentEmbeddings(sessionId: string, limit = 10): number[][] {
    const ringBuffer = this.ringBuffers.get(sessionId);
    if (!ringBuffer) {
      return [];
    }

    const recent = ringBuffer.getRecent(limit);
    return Array.from(recent)
      .map((u) => u.embedding)
      .filter((e): e is number[] => Array.isArray(e) && e.length > 0)
      .reverse();
  }

  getRecentUtterancesChronological(
    sessionId: string,
    options?: { excludeUtteranceId?: string; limit?: number }
  ): Utterance[] {
    const ringBuffer = this.ringBuffers.get(sessionId);
    if (!ringBuffer) {
      return [];
    }

    const excludeId = options?.excludeUtteranceId;
    const limitOut = Math.min(Math.max(options?.limit ?? 48, 1), 120);

    const turns = ringBuffer.getAll();
    const end = excludeId
      ? turns.findIndex((u) => u.utteranceId === excludeId)
      : turns.length;
    // An evicted trigger has no provably earlier history left.
    const recentNewestFirst = turns.slice(0, Math.max(0, end));

    const ascending = [...recentNewestFirst].sort(
      (first, second) => first.timestamp - second.timestamp
    );

    return ascending.slice(Math.max(0, ascending.length - limitOut));
  }

  async applyTier2TopicDelta(
    sessionId: string,
    topicId: string | undefined,
    delta: Tier2TopicDelta
  ): Promise<void> {
    if (!topicId) {
      return;
    }

    await this.topicManager.applyTier2TopicDelta(sessionId, topicId, delta);
  }

  getTopics(sessionId: string) {
    return this.topicManager.getTopics(sessionId);
  }

  getTopicLabel(
    sessionId: string,
    topicId: string | undefined
  ): string | undefined {
    if (!topicId) {
      return;
    }

    const topic = this.topicManager
      .getTopics(sessionId)
      .find((candidate) => candidate.topicId === topicId);

    return topic?.label;
  }

  async closeSession(
    sessionId: string,
    drain?: () => Promise<void>
  ): Promise<void> {
    log.info({ sessionId }, "Closing session");

    this.clearMergerFlushTimer(sessionId);

    // Drain any in-flight finalize first so the flush below can't race it
    // at merger.push / publish.
    const inflight = this.processChains.get(sessionId);
    if (inflight) {
      await inflight;
    }
    this.processChains.delete(sessionId);
    this.clearMergerFlushTimer(sessionId);

    const merger = this.mergers.get(sessionId);
    if (merger) {
      const pending = merger.flush();
      if (pending) {
        await this.publishUtterance(pending).catch((err: unknown) =>
          log.error({ err, sessionId }, "Final transcript write failed")
        );
      }
    }

    await this.awaitPublishedHandlersForSession(sessionId);
    await drain?.();

    this.previews.delete(sessionId);
    this.mergers.delete(sessionId);
    this.sequences.delete(sessionId);
    this.ringBuffers.delete(sessionId);
    for (const utteranceId of this.publishTrack.keys()) {
      if (utteranceId.startsWith(`${sessionId}:`)) {
        this.publishTrack.delete(utteranceId);
      }
    }

    this.enrichment.delete(sessionId);
    await this.topicManager.closeSession(sessionId);
    this.speakerIdentifiers.delete(sessionId);
    this.contacts.close(sessionId);
    const failure = this.writeFailures.get(sessionId);
    this.writeFailures.delete(sessionId);
    if (failure) {
      throw failure;
    }
  }

  async closeAll(): Promise<void> {
    log.info({ count: this.mergers.size }, "Closing all sessions");

    const sessionIds = [...this.mergers.keys()];

    for (const sessionId of sessionIds) {
      await this.closeSession(sessionId);
    }

    log.info({ closedCount: sessionIds.length }, "All sessions closed");
  }

  private getOrCreateMerger(sessionId: string): UtteranceMerger {
    let merger = this.mergers.get(sessionId);
    if (!merger) {
      merger = new UtteranceMerger(
        this.mergerGroupingMs,
        this.profile(sessionId).commercialCues
      );
      this.mergers.set(sessionId, merger);
    }
    return merger;
  }

  private scheduleFinal(
    result: SttResult,
    words: number,
    evidence?: SpeechEvidence,
    echo = false
  ) {
    const merger = this.mergers.get(result.sessionId);
    if (!merger) {
      return;
    }
    const hold = this.adaptive
      ? endpointWindow(result.transcript, words, evidence, merger.commercial)
      : { ms: 0 };
    merger.correctionOnly = !!hold.correctionOnly;
    this.scheduleMergerGapFlush(
      result.sessionId,
      hold.ms,
      echo ? undefined : hold.silence
    );
  }

  private clearMergerFlushTimer(sessionId: string): void {
    const handle = this.mergerFlushTimers.get(sessionId);
    if (handle !== undefined) {
      clearTimeout(handle);
      this.mergerFlushTimers.delete(sessionId);
    }
  }

  /**
   * When the merger holds a line waiting for a possible same-speaker sibling, still publish
   * past the pending audio end plus `mergerPublishGapMs` if no new final arrives — otherwise
   * pipeline and alerts lag one utterance behind realtime speech.
   */
  private scheduleMergerGapFlush(
    sessionId: string,
    windowMs: number,
    silence?: SpeechEvidence["silence"]
  ): void {
    const merger = this.mergers.get(sessionId);
    const pending = merger?.peekPending();
    if (!pending) {
      return;
    }

    const pendingEndMs = pending.timestamp + pending.duration * 1000;
    const fireAt = pendingEndMs + this.mergerPublishGapMs;
    const started =
      this.publishTrack.get(pending.utteranceId)?.finalizeStartPerf ??
      PERF.now();
    const remaining = Math.max(0, maxWindowMs - (PERF.now() - started));
    const base = Math.max(0, fireAt - Date.now());
    const delayMs = Math.ceil(
      this.adaptive ? Math.min(remaining, Math.max(base, windowMs)) : base
    );

    this.clearMergerFlushTimer(sessionId);

    // Never count the provider's wait twice when we have continuous PCM
    // for a closed amount. Recheck the same token inside the session queue.
    const credit = silence?.ms ?? 0;
    const earlyMs = Math.ceil(
      Math.max(
        0,
        base,
        pendingEndMs + windowMs - Date.now(),
        windowMs - credit + 32
      )
    );
    const firstMs = credit > 0 ? Math.min(delayMs, earlyMs) : delayMs;
    const deadline = PERF.now() + delayMs;
    const earlyFired = beginReplayWait(
      sessionId,
      pending.utteranceId,
      firstMs,
      firstMs < delayMs
    );
    const normalFired =
      firstMs < delayMs
        ? beginReplayWait(sessionId, pending.utteranceId, delayMs)
        : earlyFired;
    let handle: ReturnType<typeof setTimeout>;
    const fire = (early: boolean) => {
      const timerFired = early ? earlyFired : normalFired;
      const released = timerFired?.();
      const flush = this.enqueue(sessionId, async () => {
        if (
          this.mergerFlushTimers.get(sessionId) !== handle ||
          merger?.peekPending() !== pending
        ) {
          return;
        }
        if (early && !(silence && silence.ms >= windowMs)) {
          handle = setTimeout(
            fire,
            Math.max(0, Math.ceil(deadline - PERF.now())),
            false
          );
          this.mergerFlushTimers.set(sessionId, handle);
          return;
        }
        this.mergerFlushTimers.delete(sessionId);
        released?.();
        await this.flushMergerPendingAfterGap(sessionId);
      }).catch((error) => {
        log.error({ err: error, sessionId }, "Merger gap flush failed");
      });
      this.trackPublishedHandler(sessionId, flush);
    };
    handle = setTimeout(fire, firstMs, firstMs < delayMs);
    this.mergerFlushTimers.set(sessionId, handle);
  }

  private async flushMergerPendingAfterGap(sessionId: string): Promise<void> {
    const merger = this.mergers.get(sessionId);
    if (!merger?.hasPending()) {
      return;
    }

    const flushed = merger.flush();
    if (flushed) {
      await this.publishUtterance(flushed);
    }
  }

  private generateUtteranceId(sessionId: string): string {
    const sequence = this.sequences.get(sessionId) || 0;
    this.sequences.set(sessionId, sequence + 1);
    const generation = this.generation?.(sessionId);
    return generation === undefined
      ? `${sessionId}:${sequence}`
      : `${sessionId}:${generation}:${sequence}`;
  }

  private resolveSpeaker(
    sessionId: string,
    diarizationIndex: number,
    timestamp: number
  ): Utterance["speaker"] {
    const identifier = this.speakerIdentifiers.get(sessionId);
    if (identifier) {
      return identifier.identifySpeakerForFinal(diarizationIndex, timestamp);
    }
    return createUnidentifiedSpeaker(diarizationIndex);
  }

  private trackPublishedHandler(
    sessionId: string,
    promise: Promise<unknown>
  ): void {
    let bucket = this.publishedHandlerInflight.get(sessionId);
    if (!bucket) {
      bucket = new Set();
      this.publishedHandlerInflight.set(sessionId, bucket);
    }
    bucket.add(promise);
    promise.finally(() => {
      bucket?.delete(promise);
      if (bucket && bucket.size === 0) {
        this.publishedHandlerInflight.delete(sessionId);
      }
    });
  }

  private async awaitPublishedHandlersForSession(
    sessionId: string
  ): Promise<void> {
    const bucket = this.publishedHandlerInflight.get(sessionId);
    if (!bucket || bucket.size === 0) {
      return;
    }
    await Promise.allSettled([...bucket]);
  }

  private async publishTopicDelta(
    sessionId: string,
    utteranceId: string,
    topicId: string
  ): Promise<void> {
    try {
      await this.publisher.publish(
        topicChannel(sessionId),
        JSON.stringify({ type: "utterance_topic", utteranceId, topicId })
      );
    } catch (error) {
      log.error(
        { err: error, sessionId, utteranceId },
        "Failed to publish utterance topic delta"
      );
    }
  }

  private async publishUtterance(
    utterance: Utterance,
    options?: UtterancePublishOptions
  ): Promise<void> {
    const source = sourceFor(utterance);
    utterance.revision = (utterance.revision ?? 0) + 1;
    if (source) {
      utterance[speechSource] = { ...source, revision: utterance.revision };
    }
    if (this.persist) {
      try {
        const record = { ...utterance };
        await this.persist(record).catch(() => this.persist?.(record));
      } catch (error) {
        this.writeFailures.set(
          utterance.sessionId,
          error instanceof Error ? error : new Error(String(error))
        );
        throw error;
      }
    }
    if (options?.republish === "qualification") {
      this.ringBuffers.get(utterance.sessionId)?.push(utterance);
    }
    if (!options?.republish) {
      this.enqueueTopic(utterance);
    }
    const snapshot = { ...utterance };
    const channel = utteranceChannel(utterance.sessionId);
    const message = JSON.stringify(snapshot, (key, value) =>
      key === "embeddingPromise" ? undefined : value
    );

    const track = this.publishTrack.get(utterance.utteranceId);
    if (track) {
      this.publishTrack.delete(utterance.utteranceId);
      recordHistogram(
        "finalizer.merger_hold_ms",
        PERF.now() - track.finalizeStartPerf
      );
      if (Number.isFinite(track.sttTs) && track.sttTs > 0) {
        recordHistogram(
          "finalizer.stt_final_to_publish_ms",
          Date.now() - track.sttTs
        );
      }
    }

    for (const handler of this.publishedHandlers) {
      const inflight = Promise.resolve(handler(snapshot, options)).catch(
        (error) => {
          log.error(
            { err: error, utteranceId: utterance.utteranceId },
            "Utterance published handler failed"
          );
        }
      );
      this.trackPublishedHandler(utterance.sessionId, inflight);
    }

    try {
      await this.publisher.publish(channel, message);

      log.info(
        {
          sessionId: utterance.sessionId,
          utteranceId: utterance.utteranceId,
          topicId: utterance.topicId,
        },
        "Published utterance"
      );
    } catch (error) {
      log.error(
        { err: error, utteranceId: utterance.utteranceId },
        "Failed to publish utterance"
      );
    }
  }
}

// A merged turn can contain more than one remote index. Never pick one
// to authorize a future contact confirmation for the entire span.
function detachedVoice(turn: Utterance, voices: Utterance["speaker"][]) {
  const indices = turn.speaker.diarizationIndices;
  const first = indices[0];
  if (indices.length === 1 && first !== undefined) {
    const match = voices.find((voice) =>
      voice.diarizationIndices.includes(first)
    );
    if (match) {
      return match;
    }
  }
  return createDisputedSpeaker(1999);
}

const REPEATED_PUNCTUATION = /([.!?]){2,}/g;
const ENDS_WITH_PUNCTUATION = /[.!?।]$/u;
const WHITESPACE = /\s+/;

function normalizePunctuation(text: string): string {
  let cleaned = text.trim();

  if (cleaned.length === 0) {
    return "";
  }

  cleaned = cleaned.replace(/\s+/g, " ");

  cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);

  cleaned = cleaned.replace(REPEATED_PUNCTUATION, "$1");

  if (!ENDS_WITH_PUNCTUATION.test(cleaned)) {
    cleaned += ".";
  }

  return cleaned;
}

function countWords(text: string): number {
  return text
    .trim()
    .split(WHITESPACE)
    .filter((word) => word.length > 0).length;
}
