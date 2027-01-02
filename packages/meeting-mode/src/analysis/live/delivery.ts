import { personalCategory } from "@larity/contracts/alerts";
import type { Alert } from "../../alerts/types";
import { createAlert } from "../../alerts/types";
import { createMeetingModeLogger } from "../../logger";
import type { Utterance } from "../../transcript/utterances/types";
import type {
  LiveDelivery,
  PipelineEngineDependencies,
  Tier4AlertsPublisher,
} from "../engine-types";
import { incrementCounter, recordHistogram } from "../metrics";
import type { SpeakerStateTracker } from "../speaker-state/tracker";
import type { SpeakerStateAlert } from "../speaker-state/types";
import { buildAlertFromTier4Response } from "../tiers/tier4/tier4-alert";
import type { Tier4Response } from "../types";
import type { SpeakerSignal } from "./checkpoints";
import type { ClaimReference } from "./claim-index";
import type { LiveAnalysis } from "./live-analyzer";
import { type LiveRevisions, replaces } from "./revisions";
import { retryOnce, type SignalJournal } from "./signal-journal";

const log = createMeetingModeLogger("alert-delivery");

interface DeliveryOptions {
  getAgendaItems: NonNullable<PipelineEngineDependencies["getAgendaItems"]>;
  getTopics?: PipelineEngineDependencies["getTopics"];
  publisher?: Tier4AlertsPublisher;
  tracker: SpeakerStateTracker;
}

interface SpeakerDelivery {
  engagementOnly?: boolean;
  signal?: AbortSignal;
  signals?: SignalJournal;
}

interface Correction {
  analysis: LiveAnalysis;
  candidates: ClaimReference[];
  currentTurn: () => Utterance;
  deliveries?: LiveDelivery[];
  isCurrent: () => boolean;
  prior?: Utterance;
  revisions: LiveRevisions;
  signal: AbortSignal;
}

export class AlertDelivery {
  readonly publisher?: Tier4AlertsPublisher;
  private readonly options: Omit<DeliveryOptions, "publisher">;

  constructor({ publisher, ...options }: DeliveryOptions) {
    this.options = options;
    this.publisher = publisher;
  }

  async retractCorrection({
    revisions,
    currentTurn,
    isCurrent,
    prior,
    analysis,
    candidates,
    deliveries = [],
    signal,
  }: Correction) {
    const changed = new Set<string>();
    const pub = this.publisher;
    if (
      !pub?.retract ||
      signal.aborted ||
      analysis.incomplete ||
      deliveries.some((d) => !d.surfaced)
    ) {
      return { changed, incomplete: analysis.incomplete };
    }
    const failure = (error: unknown) => {
      revisions.withdrawalFailed(currentTurn().utteranceId);
      incrementCounter("pipeline.live_retract_failed_total");
      log.warn({ err: error }, "Live retraction failed");
    };
    if (
      prior &&
      analysis.correctedUtteranceId === prior.utteranceId &&
      replaces(currentTurn(), prior)
    ) {
      if (!isCurrent()) {
        return { changed, incomplete: true };
      }
      await revisions.retract(pub, prior).catch(failure);
      changed.add(prior.utteranceId);
    }
    for (const target of analysis.corrections ?? []) {
      // A host may have reassigned the correcting voice during inference
      // or delivery. Require the same owner check as a restored correction.
      if (!isCurrent()) {
        return { changed, incomplete: true };
      }
      const utterance = currentTurn();
      if (
        !candidates.includes(target) ||
        revisions.claims.restoreTarget(
          target.utteranceId,
          target.claimIndex,
          utterance
        )?.text !== target.text
      ) {
        continue;
      }
      await revisions.correct(pub, utterance.sessionId, target).catch(failure);
      if (revisions.claims.retired(target.utteranceId, target.claimIndex)) {
        revisions.noteCorrection(utterance, target);
        changed.add(target.utteranceId);
      }
    }
    return { changed, incomplete: analysis.incomplete };
  }

  publishRisks(
    revisions: LiveRevisions,
    utterance: Utterance,
    analysis: LiveAnalysis,
    queuedAtMs?: number
  ) {
    const risks =
      analysis.responses ?? (analysis.response ? [analysis.response] : []);
    const targets = analysis.corrections ?? [];
    return Promise.all(
      risks.map((risk) =>
        this.publishLiveAlert(revisions, utterance, risk, targets, queuedAtMs)
      )
    );
  }

  private async publishLiveAlert(
    revisions: LiveRevisions,
    utterance: Utterance,
    response: Tier4Response,
    targets: ClaimReference[],
    queuedAtMs?: number
  ): Promise<LiveDelivery> {
    const delivery: LiveDelivery = {
      category: response.alertType,
      claimIndex: response.claimIndex,
      surfaced: false,
    };
    if (!this.publisher) {
      return delivery;
    }
    const alert = buildAlertFromTier4Response({
      response,
      triggerUtteranceId: utterance.utteranceId,
      speaker: utterance.speaker,
      topicId: response.clarityTopicId ?? utterance.topicId,
    });
    if (!alert) {
      return delivery;
    }
    if (
      response.guardrail &&
      !revisions.replacementReceipt(utterance, targets, response, alert)
    ) {
      return { ...delivery, failed: true };
    }
    try {
      if (
        !(await revisions.publish(
          this.publisher,
          utterance.sessionId,
          alert,
          response
        ))
      ) {
        return delivery;
      }
      if (queuedAtMs !== undefined) {
        recordHistogram(
          "pipeline.utterance_to_alert_ms",
          Date.now() - queuedAtMs
        );
      }
      if (response.alertType === "missing_clarity" && alert.topicId) {
        this.options.tracker.recordClarity(utterance.sessionId, alert.topicId);
      }
      return { ...delivery, surfaced: true, alertId: alert.id };
    } catch (error) {
      delivery.failed = true;
      incrementCounter("pipeline.live_publish_failed_total");
      log.warn({ err: error }, "Live alert publication failed");
      return delivery;
    }
  }

  async publishSpeakerAlerts(
    utterance: Utterance,
    isMeetingEnd = false,
    { engagementOnly, signal, signals }: SpeakerDelivery = {}
  ): Promise<number> {
    if (signal?.aborted) {
      return 0;
    }
    const alerts = this.options.tracker.checkAlerts(
      utterance.sessionId,
      utterance,
      this.options.getTopics?.(utterance.sessionId) ?? [],
      this.options.getAgendaItems(utterance.sessionId),
      isMeetingEnd,
      engagementOnly
    );

    if (alerts.length === 0 || !this.publisher) {
      return 0;
    }

    const publisher = this.publisher;

    let published = 0;
    await Promise.all(
      alerts.map(async (ssAlert) => {
        try {
          const alert = speakerStateAlertToAlert(ssAlert, utterance);
          if (!alert) {
            return;
          }
          const notice: SpeakerSignal = {
            key: ssAlert.key,
            category: ssAlert.category,
            delivered: false,
            targetUserId: alert.targetUserId,
          };
          // A speaker notice may be produced after the paid decision has
          // settled. Record it independently before the first publish.
          if (signals && !(await signals.save(utterance, alert.id, notice))) {
            incrementCounter("pipeline.speaker_signal_fenced_total");
            return;
          }
          if (signal?.aborted) {
            return;
          }
          await retryOnce(
            () => publisher.publish(utterance.sessionId, alert),
            signal
          );
          published += 1;
          if (
            signals &&
            !(await signals.save(utterance, alert.id, {
              ...notice,
              delivered: true,
            }))
          ) {
            incrementCounter("pipeline.speaker_signal_fenced_total");
          }
        } catch (error) {
          incrementCounter("pipeline.speaker_signal_failed_total");
          log.warn(
            { err: error, utteranceId: utterance.utteranceId },
            "Speaker state alert publishing failed"
          );
        }
      })
    );
    return published;
  }
}

export function recordSpeakerAlertLatency(
  surfaced: boolean,
  count: number,
  queuedAtMs?: number
): void {
  if (!surfaced && count && queuedAtMs !== undefined) {
    recordHistogram("pipeline.utterance_to_alert_ms", Date.now() - queuedAtMs);
  }
}

function speakerStateAlertToAlert(
  ssAlert: SpeakerStateAlert,
  utterance: Utterance
): Alert | null {
  const personal = personalCategory(ssAlert.category);
  const { speaker } = utterance;
  if (
    personal &&
    (!speaker.userId || speaker.type !== "TEAM" || !(speaker.confidence > 0))
  ) {
    return null;
  }
  return createAlert({
    category: ssAlert.category,
    severity: ssAlert.severity,
    speaker: utterance.speaker,
    triggerUtteranceId: utterance.utteranceId,
    topicId: ssAlert.topicId ?? utterance.topicId ?? "",
    title: ssAlert.message,
    message: ssAlert.surfaceReason,
    suggestion: ssAlert.suggestion,
    routing: personal ? "personal" : "shared",
    targetUserId: personal ? speaker.userId : undefined,
    confidence: ssAlert.confidence,
    triggerTier: 2,
  });
}
