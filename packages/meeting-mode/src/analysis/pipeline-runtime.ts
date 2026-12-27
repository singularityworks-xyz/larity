import { directoryMatch, remoteIndex } from "@larity/contracts/speakers";
import type { PreloadedContextPayload } from "../constraint/types";
import { CostManager } from "../cost/manager";
import { createMeetingModeLogger } from "../logger";
import type { Utterance } from "../transcript/utterances/types";
import type {
  CommitmentManagerAdapter,
  ConstraintManagerAdapter,
  PipelineDependencies,
  PipelineFinalizerAdapter,
} from "./engine-types";
import { AlertDelivery } from "./live/delivery";
import { incrementCounter } from "./metrics";
import { PreFilter, type PreFilterDecision } from "./pre-filter";
import { SpeakerStateTracker } from "./speaker-state/tracker";
import { Tier1StructuralDetector } from "./tiers/tier1/tier1";
import { Tier2Classifier } from "./tiers/tier2/tier2";
import { Tier3SearchEngine } from "./tiers/tier3/tier3";
import type { Tier2Classification } from "./types";

const log = createMeetingModeLogger("pipeline-engine");

interface SessionPipelineState {
  contextPayload: PreloadedContextPayload | null;
  hydrated: boolean;
  knownClientMembers: Array<{ id: string; name: string }>;
  lastClassified?: Utterance;
  suggestedVoices: Set<number>;
}

export abstract class PipelineRuntime {
  private readonly preFilter: PreFilter;
  protected readonly tier1: Tier1StructuralDetector;
  protected readonly tier2: Tier2Classifier;
  protected readonly tier3: Tier3SearchEngine;
  protected readonly sessions = new Map<string, SessionPipelineState>();

  protected readonly finalizer: PipelineFinalizerAdapter;
  protected readonly constraintManager: ConstraintManagerAdapter;
  protected readonly commitmentManager: CommitmentManagerAdapter;
  private readonly getContextPayload: PipelineDependencies["getContextPayload"];
  protected readonly getCurrentTopicLabel: NonNullable<
    PipelineDependencies["getCurrentTopicLabel"]
  >;
  protected readonly delivery: AlertDelivery;
  protected readonly costManager: CostManager;
  protected readonly speakerStateTracker: SpeakerStateTracker;
  private readonly getKnownClientMembers: NonNullable<
    PipelineDependencies["getKnownClientMembers"]
  >;
  private readonly onSpeakerIdentityGuessed?: PipelineDependencies["onSpeakerIdentityGuessed"];
  private readonly onPipelineSessionClosed?: (sessionId: string) => void;
  protected readonly sessionControllers = new Map<string, AbortController>();
  private readonly hydrationTasks = new Map<string, Promise<void>>();

  constructor(deps: PipelineDependencies) {
    this.preFilter = deps.preFilter ?? new PreFilter();
    this.tier1 = deps.tier1 ?? new Tier1StructuralDetector();
    this.tier2 = deps.tier2 ?? new Tier2Classifier();
    this.tier3 = deps.tier3 ?? new Tier3SearchEngine();
    this.finalizer = deps.finalizer;
    this.constraintManager = deps.constraintManager;
    this.commitmentManager = deps.commitmentManager;
    this.getContextPayload = deps.getContextPayload;
    this.getCurrentTopicLabel =
      deps.getCurrentTopicLabel ?? (async () => undefined);
    this.costManager = deps.costManager ?? new CostManager();
    this.speakerStateTracker =
      deps.speakerStateTracker ?? new SpeakerStateTracker();
    this.delivery = new AlertDelivery({
      publisher: deps.tier4Alerts,
      tracker: this.speakerStateTracker,
      getTopics: deps.getTopics,
      getAgendaItems:
        deps.getAgendaItems ??
        ((id) =>
          this.sessions.get(id)?.contextPayload?.calendarAgendaItems ?? []),
    });
    this.getKnownClientMembers = deps.getKnownClientMembers ?? (async () => []);
    this.onSpeakerIdentityGuessed = deps.onSpeakerIdentityGuessed;
    this.onPipelineSessionClosed = deps.onPipelineSessionClosed;
  }

  protected runPreFilter(
    utterance: Utterance
  ): PreFilterDecision & { preFilterMs: number } {
    const preFilterStart = performance.now();
    const decision = this.preFilter.evaluate(utterance);
    const preFilterMs = performance.now() - preFilterStart;

    return {
      ...decision,
      preFilterMs,
    };
  }

  protected getSessionController(sessionId: string): AbortController {
    let controller = this.sessionControllers.get(sessionId);
    if (!controller) {
      controller = new AbortController();
      this.sessionControllers.set(sessionId, controller);
    }
    return controller;
  }

  protected suggestSpeaker({ sessionId, channel, speaker, text }: Utterance) {
    if (
      !this.onSpeakerIdentityGuessed ||
      speaker.nameDisputed ||
      channel !== 1 ||
      speaker.type !== "EXTERNAL" ||
      speaker.userId ||
      speaker.isCurrentUser ||
      speaker.confidence > 0
    ) {
      return;
    }
    const session = this.sessions.get(sessionId);
    const index = remoteIndex(speaker.speakerId);
    if (
      !session ||
      index === null ||
      speaker.diarizationIndices.length !== 1 ||
      speaker.diarizationIndices[0] !== index ||
      session.suggestedVoices.has(index)
    ) {
      return;
    }
    const match = directoryMatch(text, session.knownClientMembers);
    if (!match) {
      return;
    }
    try {
      this.onSpeakerIdentityGuessed(
        sessionId,
        String(index),
        match.id,
        match.name
      );
      session.suggestedVoices.add(index);
    } catch (error) {
      log.warn(
        { err: error, sessionId },
        "Could not publish speaker suggestion"
      );
    }
  }

  closeSession(sessionId: string): void {
    this.sessionControllers.get(sessionId)?.abort();
    this.sessionControllers.delete(sessionId);
    this.hydrationTasks.delete(sessionId);
    this.preFilter.closeSession(sessionId);
    this.costManager
      .closeSession(sessionId)
      .catch((err: unknown) =>
        log.error({ err, sessionId }, "Usage cleanup failed")
      );
    this.tier1.closeSession(sessionId);
    this.speakerStateTracker.closeSession(sessionId);
    this.sessions.delete(sessionId);
    this.onPipelineSessionClosed?.(sessionId);
  }

  closeAll(): void {
    for (const controller of this.sessionControllers.values()) {
      controller.abort();
    }
    this.sessionControllers.clear();
    this.hydrationTasks.clear();
    this.preFilter.closeAll();
    this.tier1.closeAll();
    this.speakerStateTracker.closeAll();
    this.sessions.clear();
  }

  protected async applyTier2SideEffects(
    utterance: Utterance,
    classification: Tier2Classification,
    signal?: AbortSignal
  ): Promise<void> {
    if (signal?.aborted) {
      return;
    }
    const { sessionId, embedding, topicId } = utterance;
    if (classification.topicDelta && topicId) {
      await this.finalizer.applyTier2TopicDelta(
        sessionId,
        topicId,
        classification.topicDelta
      );
    }

    if (signal?.aborted) {
      return;
    }
    await this.maybeWriteCommitment(utterance, embedding, { classification });
  }

  private async maybeWriteCommitment(
    utterance: Utterance,
    embedding: number[] | undefined,
    tier2: { classification: Tier2Classification }
  ): Promise<void> {
    if (
      tier2.classification.intent !== "commitment" &&
      tier2.classification.intent !== "decision"
    ) {
      return;
    }

    const type =
      tier2.classification.commitmentType ??
      (tier2.classification.intent === "decision" ? "scope" : "general");

    try {
      await this.commitmentManager.addCommitment(utterance.sessionId, {
        statement: utterance.text,
        normalizedStatement: utterance.text,
        speaker: utterance.speaker,
        topicId: utterance.topicId ?? "general",
        type,
        timestamp: utterance.timestamp,
        utteranceId: utterance.utteranceId,
        embedding: embedding ?? [],
        extractedData: {
          deadline: tier2.classification.extractedData.deadline,
          quantity: tier2.classification.extractedData.quantity,
          scope: tier2.classification.extractedData.scope
            ? [tier2.classification.extractedData.scope]
            : undefined,
          amount: tier2.classification.extractedData.amount,
          currency: tier2.classification.extractedData.currency,
        },
      });
    } catch (error) {
      log.warn(
        { err: error, utteranceId: utterance.utteranceId },
        "Commitment write failed in tier2"
      );
    }
  }

  protected ensureSessionHydrated(sessionId: string): Promise<void> {
    const pending = this.hydrationTasks.get(sessionId);
    if (pending) {
      return pending;
    }
    const controller = this.getSessionController(sessionId);
    const task = this.hydrateSession(sessionId, controller.signal).finally(
      () => {
        if (this.hydrationTasks.get(sessionId) === task) {
          this.hydrationTasks.delete(sessionId);
        }
      }
    );
    this.hydrationTasks.set(sessionId, task);
    return task;
  }

  private async hydrateSession(
    sessionId: string,
    signal: AbortSignal
  ): Promise<void> {
    const existing = this.sessions.get(sessionId);
    if (existing?.hydrated) {
      return;
    }

    const contextPayload = await this.getContextPayload(sessionId);
    if (signal.aborted) {
      return;
    }
    const memberTask = this.getKnownClientMembers(sessionId).catch((error) => {
      log.warn(
        { err: error, sessionId },
        "Known client members lookup failed; proceeding without candidates"
      );
      return [];
    });
    const [, , , knownClientMembers] = await Promise.all([
      this.constraintManager.ensureHydrated(sessionId, contextPayload),
      this.commitmentManager.hydrateSession(sessionId),
      this.costManager.primeSessionCost(sessionId),
      memberTask,
    ]);
    if (signal.aborted) {
      return;
    }
    this.seedContext(sessionId, contextPayload);

    this.sessions.set(sessionId, {
      hydrated: true,
      suggestedVoices: new Set(),
      contextPayload,
      knownClientMembers,
    });
    log.info({ sessionId }, "Pipeline session hydrated");
  }

  protected seedContext(
    sessionId: string,
    payload: PreloadedContextPayload | null
  ) {
    this.tier1.seedContext(sessionId, payload);
  }

  async refreshSessionMembers(sessionId: string): Promise<void> {
    try {
      const members = await this.getKnownClientMembers(sessionId);
      const state = this.sessions.get(sessionId);
      if (state) {
        state.knownClientMembers = members;
      }
    } catch (error) {
      log.warn(
        { err: error, sessionId },
        "Client members refresh failed; keeping cached list"
      );
    }
  }

  protected async ensureUtteranceEmbedding(
    utterance: Utterance,
    budgetMs?: number,
    proof?: Promise<boolean>
  ): Promise<true | undefined> {
    if (utterance.embedding && utterance.embedding.length > 0) {
      return;
    }
    if (!utterance.embeddingPromise) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pending = utterance.embeddingPromise;
      const resolved = budgetMs
        ? await Promise.race([
            pending,
            ...(proof
              ? [
                  proof.then(
                    (skip) => (skip ? null : pending),
                    () => pending
                  ),
                ]
              : []),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => {
                incrementCounter("pipeline.embedding_deadline_total");
                resolve(undefined);
              }, budgetMs);
            }),
          ])
        : await pending;
      if (resolved === null) {
        incrementCounter("pipeline.embedding_not_needed_total");
        return true;
      }
      if (resolved && resolved.length > 0) {
        utterance.embedding = resolved;
      }
    } catch {
      /* tiers tolerate missing embeddings */
    } finally {
      clearTimeout(timer);
      utterance.embeddingPromise = undefined;
    }
  }
}
