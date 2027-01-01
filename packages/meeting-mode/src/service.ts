import { prisma } from "@larity/db/client";
import { type Lease, recordTurn } from "@larity/db/meeting-runtime";
import { getRedisClient, publishSystemEvent } from "@larity/db/redis";
import type { Redis } from "ioredis";
import {
  AlertPublisher,
  type AlertPublisherConfig,
  sessionAlertPublisher,
} from "./alerts/publisher";
import { MeetingPipelineEngine } from "./analysis/engine";
import { analysisStore } from "./analysis/live/checkpoints";
import { sessionAnalyzer } from "./analysis/live/live-decision";
import {
  createGeminiTier2Extractor,
  createLiveTier2Enricher,
} from "./analysis/live/tier2-enrichment";
import { getMetricsSnapshot } from "./analysis/metrics";
import { publishPipelineEvaluationTrace } from "./analysis/pipeline-trace";
import { PreFilter } from "./analysis/pre-filter";
import { SpeakerStateTracker } from "./analysis/speaker-state/tracker";
import { Tier1StructuralDetector } from "./analysis/tiers/tier1/tier1";
import { requestClefTier2 } from "./analysis/tiers/tier2/clef";
import { Tier2Classifier } from "./analysis/tiers/tier2/tier2";
import { Tier3SearchEngine } from "./analysis/tiers/tier3/tier3";
import { CommitmentManager } from "./commitment/manager";
import { loadMeetingContext } from "./constraint/context";
import { ConstraintManager } from "./constraint/manager";
import { CostManager, hasPricingForModel } from "./cost/manager";
import {
  CLEF_TIER2_MODEL,
  CLOUDFLARE_ACCOUNT_ID,
  CLOUDFLARE_AUTH_TOKEN,
  EMBER_ENABLED,
  GEMINI_TIER4_MODEL,
  LIVE_ALERT_MODE,
  LIVE_CLASSIFIER_MODEL,
  LIVE_DECISION_MODEL,
  LIVE_TIER2_PROVIDER,
  validateEnv,
} from "./env";
import { startSubscriber, stopSubscriber } from "./events/subscriber";
import { rootLogger } from "./logger";
import type { GoogleGenAIEmbedder } from "./topic/embedder";
import { SpeakerManager } from "./transcript/speakers/manager";
import { UtteranceFinalizer } from "./transcript/utterances/finalizer";

const METRICS_DUMP_INTERVAL_MS = 30_000;

function assertModelPricing(): void {
  const models = [LIVE_DECISION_MODEL];
  if (EMBER_ENABLED || LIVE_TIER2_PROVIDER === "generalcompute") {
    models.push(LIVE_CLASSIFIER_MODEL);
  } else {
    models.push(GEMINI_TIER4_MODEL);
    if (LIVE_TIER2_PROVIDER === "clef") {
      models.push(CLEF_TIER2_MODEL);
    }
  }
  for (const model of models) {
    if (!hasPricingForModel(model)) {
      throw new Error(
        `No cost pricing for configured model "${model}" — add it to MODEL_PRICING in cost/manager.ts`
      );
    }
  }
}

function createConfiguredLiveTier2Enricher() {
  if (EMBER_ENABLED || LIVE_TIER2_PROVIDER === "generalcompute") {
    return;
  }
  return createLiveTier2Enricher({
    extract: createGeminiTier2Extractor(),
    classify:
      LIVE_TIER2_PROVIDER === "clef"
        ? (input, signal) =>
            requestClefTier2(input, signal, {
              accountId: CLOUDFLARE_ACCOUNT_ID,
              token: CLOUDFLARE_AUTH_TOKEN,
            })
        : undefined,
  });
}

let finalizer: UtteranceFinalizer | null = null;
let speakerManager: SpeakerManager | null = null;
let commitmentManager: CommitmentManager | null = null;
let constraintManager: ConstraintManager | null = null;
let pipelineEngine: MeetingPipelineEngine | null = null;
let costManager: CostManager | null = null;

const alertPublisherCache = new Map<string, AlertPublisher>();
let metricsTimer: ReturnType<typeof setInterval> | undefined;

export async function shutdown(signal: string): Promise<void> {
  rootLogger.info({ signal }, "Stopping meeting mode");
  if (metricsTimer) {
    clearInterval(metricsTimer);
  }
  metricsTimer = undefined;
  stopSubscriber();
  if (finalizer) {
    await finalizer.closeAll();
  }
  if (commitmentManager) {
    await commitmentManager.closeAll();
  }
  if (constraintManager) {
    await constraintManager.closeAll();
  }
  alertPublisherCache.clear();
  pipelineEngine?.closeAll();
  finalizer = null;
  speakerManager = null;
  commitmentManager = null;
  constraintManager = null;
  pipelineEngine = null;
  costManager = null;
}

export async function resumeLiveAnalysis(sessionId: string) {
  if (LIVE_ALERT_MODE === "grouped") {
    await pipelineEngine?.resumeAnalysis(sessionId);
  }
}

export function abandonLiveAnalysis(sessionId: string) {
  if (LIVE_ALERT_MODE === "grouped") {
    pipelineEngine?.closeSession(sessionId);
  }
}

export function startMeetingModeService(
  leaseFor: (id: string) => Lease,
  publishGroupedAlert?: AlertPublisherConfig["redis"]["publish"],
  replayMiniLM?: Pick<GoogleGenAIEmbedder, "embed">
): void {
  if (
    replayMiniLM &&
    (process.env.NODE_ENV !== "test" ||
      process.env.LARITY_RELEASE !== "fixture")
  ) {
    throw new Error("Local embedding replay requires an isolated test fixture");
  }
  if (LIVE_ALERT_MODE === "grouped" && !publishGroupedAlert) {
    throw new Error(
      "Grouped alerts require an acknowledged delivery transport"
    );
  }
  rootLogger.info("Starting Larity Meeting Mode service...");
  validateEnv();
  assertModelPricing();

  const redisClient = getRedisClient();
  if (!redisClient) {
    throw new Error("Redis client is not available");
  }

  speakerManager = new SpeakerManager(redisClient);
  commitmentManager = new CommitmentManager(
    redisClient as unknown as ConstructorParameters<typeof CommitmentManager>[0]
  );
  constraintManager = new ConstraintManager(
    redisClient as unknown as ConstructorParameters<typeof ConstraintManager>[0]
  );
  costManager = new CostManager(redisClient as Redis);

  finalizer = new UtteranceFinalizer(
    {
      publish: (channel, message) => redisClient.publish(channel, message),
      hset: (key, field, value) => redisClient.hset(key, field, value),
    },
    {
      generation: (id) => leaseFor(id).generation,
      persist: (turn) => {
        const lease = leaseFor(turn.sessionId);
        if (
          !(
            turn.utteranceId.startsWith(
              `${turn.sessionId}:${lease.generation}:`
            ) && turn.revision
          ) ||
          turn.channel === undefined
        ) {
          throw new Error("Invalid transcript owner or revision");
        }
        const { speaker } = turn;
        let kind = "unknown";
        if (speaker.confidence > 0) {
          if (speaker.type === "EXTERNAL") {
            kind = "external";
          } else if (speaker.userId) {
            kind = "team";
          }
        }
        return recordTurn(
          lease,
          {
            sessionId: turn.sessionId,
            turnId: turn.utteranceId,
            revision: turn.revision,
            channel: turn.channel,
            offsetSamples: Math.round(turn.startOffset * 16_000),
            lengthSamples: Math.max(1, Math.round(turn.duration * 16_000)),
            text: turn.text,
            speaker: { ...speaker, kind, speechTimestamp: turn.timestamp },
          },
          LIVE_ALERT_MODE === "grouped"
        );
      },
      dependencies: replayMiniLM ? { embedder: replayMiniLM } : undefined,
      topicManager: {
        minilm: !!replayMiniLM,
        embedder: replayMiniLM,
        enableAsyncSummarization: false,
      },
    }
  );

  function publisher(sessionId: string) {
    if (LIVE_ALERT_MODE === "grouped") {
      leaseFor(sessionId);
    }
    let pub = alertPublisherCache.get(sessionId);
    if (!pub) {
      const transport =
        LIVE_ALERT_MODE === "grouped" && publishGroupedAlert
          ? { publish: publishGroupedAlert }
          : (redisClient as Redis);
      pub = new AlertPublisher({ redis: transport, sessionId });
      alertPublisherCache.set(sessionId, pub);
    }
    return pub;
  }

  pipelineEngine = new MeetingPipelineEngine({
    analysisStore:
      LIVE_ALERT_MODE === "grouped"
        ? (sessionId) => analysisStore(leaseFor(sessionId), sessionId)
        : undefined,
    finalizer,
    constraintManager,
    commitmentManager,
    costManager,
    preFilter: new PreFilter(),
    tier1: new Tier1StructuralDetector(),
    tier2: new Tier2Classifier(),
    tier3: new Tier3SearchEngine({ minilm: !!replayMiniLM }),
    // MiniLM clusters are retrieval hints. A cluster boundary cannot
    // independently establish that the meeting has left an issue unresolved.
    speakerStateTracker:
      replayMiniLM && LIVE_ALERT_MODE === "grouped"
        ? new SpeakerStateTracker({ clarityFromTopicShift: false })
        : undefined,
    liveAnalyzer: sessionAnalyzer(),
    liveCostPolicy: LIVE_ALERT_MODE === "grouped" ? "meter" : "legacy",
    liveTier2Enricher: createConfiguredLiveTier2Enricher(),
    onLiveTier2Degraded: (sessionId) =>
      publishSystemEvent(sessionId, {
        source: "gemini",
        severity: "warning",
        code: "TIER2_EXTRACTION_DEGRADED",
        message:
          "Meeting detail extraction was unavailable for a recent utterance. Live alert checks can continue.",
      }),
    tier4Alerts: sessionAlertPublisher(LIVE_ALERT_MODE, publisher),
    onPipelineSessionClosed: (sessionId) => {
      alertPublisherCache.delete(sessionId);
    },
    getContextPayload: async (sessionId) => {
      const payload = await loadMeetingContext(redisClient, sessionId);
      if (!payload && LIVE_ALERT_MODE === "grouped") {
        throw new Error("Live policy context unavailable");
      }
      return payload;
    },
    getTopics: (sessionId) => finalizer?.getTopics(sessionId) ?? [],
    getCurrentTopicLabel: async (sessionId, topicId) =>
      finalizer?.getTopicLabel(sessionId, topicId),
    getKnownClientMembers: async (sessionId) => {
      try {
        const meeting = await prisma.meeting.findFirst({
          where: { runtime: { sessionId } },
          select: {
            client: {
              select: { members: { select: { id: true, name: true } } },
            },
          },
        });
        return meeting?.client?.members ?? [];
      } catch (err) {
        rootLogger.error(
          { err, sessionId },
          "Failed to fetch known client members"
        );
        return [];
      }
    },
    onSpeakerIdentityGuessed: (sessionId, index, memberId, name) => {
      const event = {
        type: "SPEAKER_IDENTITY_GUESSED",
        payload: {
          sessionId,
          deepgramIndex: index,
          clientMemberId: memberId,
          name,
        },
      };
      (async () => {
        try {
          await redisClient.publish(
            `meeting.speaker_identity_guessed.${sessionId}`,
            JSON.stringify(event)
          );
        } catch (err) {
          rootLogger.warn(
            { err, sessionId },
            "Failed to publish SPEAKER_IDENTITY_GUESSED event"
          );
        }
      })();
    },
  });

  finalizer.onUtterancePublished((utterance, options) => {
    if (
      pipelineEngine &&
      (options?.republish === "echo" || options?.republish === "qualification")
    ) {
      return pipelineEngine.resumeRevisedTurn(utterance);
    }
    if (!pipelineEngine || options?.republish) {
      return Promise.resolve();
    }
    pipelineEngine.evaluateUtteranceQueued(utterance, (utt, evaluation) => {
      publishPipelineEvaluationTrace(redisClient, utt, evaluation).catch(
        (err: unknown) => {
          rootLogger.error(
            { err, utteranceId: utt.utteranceId },
            "Pipeline trace publish failed"
          );
        }
      );
      return Promise.resolve();
    });

    return Promise.resolve();
  });

  startSubscriber(
    finalizer,
    speakerManager,
    redisClient as unknown as Parameters<typeof startSubscriber>[2],
    commitmentManager,
    constraintManager,
    pipelineEngine
  );
  rootLogger.info("Utterance Finalizer is running");

  metricsTimer = setInterval(() => {
    rootLogger.info(
      { metrics: getMetricsSnapshot() },
      "Latency metrics snapshot"
    );
  }, METRICS_DUMP_INTERVAL_MS);
  metricsTimer.unref();

  rootLogger.info("Ready to process STT results");
}
