import { createMeetingModeLogger } from "../../logger";
import type { Utterance } from "../../transcript/utterances/types";
import type {
  PipelineEvaluationResult,
  Tier4AlertsPublisher,
} from "../engine-types";
import { incrementCounter, recordHistogram } from "../metrics";
import { buildAlertFromTier4Response } from "../tiers/tier4/tier4-alert";
import type { Tier4Response } from "../types";
import {
  type AnalysisStore,
  type Checkpoint,
  deliveryReceipt,
  type Finding,
  reviewFinding,
} from "./checkpoints";
import { type ClaimReference, explicitRevision } from "./claim-index";
import type { LiveAnalysis } from "./live-analyzer";
import {
  type DeferredTurn,
  LAST_ATTEMPT,
  LiveRecovery,
  type RecoveryBatch,
} from "./recovery";
import type { LiveRevisions } from "./revisions";

const log = createMeetingModeLogger("recovery-session");
interface Options {
  alerts: Tier4AlertsPublisher;
  analyze: (
    utterance: Utterance
  ) => Promise<
    { analysis: LiveAnalysis; candidates: ClaimReference[] } | undefined
  >;
  correct: (
    turn: Utterance,
    analysis: LiveAnalysis,
    candidates: ClaimReference[]
  ) => Promise<void>;
  delayMs?: number;
  revisions: LiveRevisions;
  sessionId: string;
  signal: AbortSignal;
  store: AnalysisStore;
}

export type LiveResult = Pick<
  PipelineEvaluationResult,
  "dropped" | "dropReason" | "runTier4" | "tier4Outcome"
>;

function deferReason(result: LiveResult) {
  if (result.tier4Outcome?.incomplete) {
    return "incomplete";
  }
  if (result.tier4Outcome?.deliveries?.some((d) => d.failed)) {
    return "delivery";
  }
  return;
}

function mapResponses(batch: RecoveryBatch, analysis: LiveAnalysis) {
  const mapped = new Map<string, Tier4Response[]>();
  for (const risk of analysis.responses ??
    (analysis.response ? [analysis.response] : [])) {
    const claim =
      risk.claimIndex !== undefined && batch.claims[risk.claimIndex];
    if (!claim) {
      return;
    }
    const id = claim.utterance.utteranceId;
    const prior = mapped.get(id) ?? [];
    prior.push({ ...risk, claimIndex: claim.index });
    mapped.set(id, prior);
  }

  return mapped;
}

export class RecoverySession {
  private readonly options: Options;
  private readonly lane: LiveRecovery;
  private readonly writes = new Set<Promise<void>>();
  private readonly live = new Set<string>();
  private restored?: Promise<void>;
  readonly history: Utterance[] = [];

  constructor(options: Options) {
    this.options = options;
    this.lane = new LiveRecovery({
      sessionId: options.sessionId,
      delayMs: options.delayMs,
      process: (batch) => this.process(batch),
      exhaust: async (item) => {
        incrementCounter("pipeline.recovery_exhausted_total");
        await this.save(item, "unresolved", "retry_limit");
      },
      refill: async () => {
        const rows = await options.store.load(true);
        return rows
          .filter(
            (r) =>
              !this.live.has(r.utterance.utteranceId) &&
              (r.checkpoint.state === "pending" ||
                r.checkpoint.state === "deferred")
          )
          .map(({ utterance, checkpoint }) => ({
            utterance,
            attempt: Math.max(1, checkpoint.attempt),
          }));
      },
    });
  }

  resume() {
    this.restored ??= this.restore();
    return this.restored;
  }
  private async restore() {
    const rows = await this.options.store.load();
    if (this.options.signal.aborted) {
      return;
    }
    for (const row of rows) {
      if (row.utterance.sessionId !== this.options.sessionId) {
        throw new Error("Unexpected transcript session");
      }
      this.options.revisions.restore(row);
    }
    this.history.push(...rows.slice(-48).map((r) => r.utterance));
    for (const { utterance, checkpoint } of rows) {
      if (checkpoint.state === "deferred" || checkpoint.state === "pending") {
        this.lane.defer({
          utterance,
          attempt: Math.max(1, checkpoint.attempt),
        });
      }
    }
  }

  accept(turn: Utterance) {
    this.live.add(turn.utteranceId);
    const priority = explicitRevision(turn.text);
    const release = priority ? this.lane.holdCorrection() : undefined;
    let finished = false;
    const finish = (result?: LiveResult, reason?: string) => {
      if (finished) {
        return;
      }
      finished = true;
      const task = this.completeLive(turn, result, reason).finally(() => {
        release?.();
        this.live.delete(turn.utteranceId);
        this.writes.delete(task);
      });
      this.writes.add(task);
    };
    return { priority, finish };
  }

  private async completeLive(
    utterance: Utterance,
    result?: LiveResult,
    reason?: string
  ) {
    if (this.options.signal.aborted || reason === "closed") {
      return;
    }
    const item = { utterance, attempt: 1 };
    if (result?.dropped) {
      await this.save(item, "filtered", result.dropReason);
      return;
    }
    const failure =
      reason ??
      (result && deferReason(result)) ??
      (this.options.revisions.snapshot(utterance.utteranceId).withdrawalPending
        ? "withdrawal"
        : undefined);
    if (failure) {
      incrementCounter("pipeline.live_deferred_total");
      await this.save(item, "deferred", failure);
      if (!this.options.signal.aborted) {
        this.lane.defer(item);
      }
      return;
    }
    if (!result?.runTier4) {
      incrementCounter("pipeline.live_cost_gated_total");
      await this.save(item, "unresolved", "cost_gate");
      return;
    }
    await this.save(item, "complete");
  }

  private async save(
    { utterance, attempt }: DeferredTurn,
    state: Checkpoint["state"],
    reason?: string,
    findings?: Finding[]
  ) {
    if (this.options.signal.aborted) {
      return false;
    }
    const outcome = this.options.revisions.snapshot(utterance.utteranceId);
    if (findings?.length) {
      outcome.findings = findings;
    }
    const checkpoint: Checkpoint = {
      version: 1,
      attempt,
      state,
      reason,
      outcome,
    };
    for (const delay of [0, 40, 160]) {
      if (delay) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      if (this.options.signal.aborted) {
        return false;
      }
      try {
        if (await this.options.store.save(utterance, checkpoint)) {
          return true;
        }
        incrementCounter("pipeline.analysis_write_rejected_total");
        return false;
      } catch (error) {
        incrementCounter("pipeline.analysis_write_failed_total");
        if (delay === 160) {
          log.warn(
            { err: error },
            "Analysis checkpoint pending after storage error"
          );
        }
      }
    }
    return false;
  }

  private async recovered(item: DeferredTurn, findings?: Finding[]) {
    const saved = await this.save(
      { ...item, attempt: item.attempt + 1 },
      "recovered",
      undefined,
      findings
    );
    if (saved) {
      incrementCounter("pipeline.recovered_turns_total");
    }
  }

  private async process(batch: RecoveryBatch) {
    const { revisions, alerts } = this.options;
    const started = performance.now();
    try {
      const single = batch.turns.length === 1 ? batch.turns[0] : undefined;
      if (single && revisions.needsWithdrawal(single.utterance.utteranceId)) {
        // Only delivery remains. A provider outage must not stall an edit
        // that was already authorized and durably recorded.
        const findings = await revisions.retryWithdrawals(
          single.utterance,
          alerts
        );
        await this.recovered(single, findings);
        return [];
      }
      return await this.evaluate(batch);
    } finally {
      recordHistogram("pipeline.recovery_ms", performance.now() - started);
    }
  }

  private async deferWithdrawal(item: DeferredTurn, findings: Finding[]) {
    this.options.revisions.withdrawalFailed(
      item.utterance.utteranceId,
      findings
    );
    const attempt = item.attempt + 1;
    if (attempt < LAST_ATTEMPT) {
      await this.save({ ...item, attempt }, "deferred", "withdrawal");
    }
  }

  private async evaluate(batch: RecoveryBatch) {
    const { analyze, signal } = this.options;
    const decision = await analyze(batch.utterance);
    if (signal.aborted) {
      return [];
    }
    if (!decision || decision.analysis.incomplete) {
      return batch.turns;
    }
    const { analysis, candidates } = decision;
    const mapped = mapResponses(batch, analysis);
    if (!mapped) {
      return batch.turns;
    }
    const failed: DeferredTurn[] = [];
    for (const item of batch.turns) {
      const { utterance } = item;
      if (signal.aborted) {
        break;
      }
      if (this.lane.blocked && !explicitRevision(utterance.text)) {
        failed.push(item);
        continue;
      }
      const settled = await this.settleTurn(
        item,
        mapped.get(utterance.utteranceId) ?? [],
        batch.turns.length === 1 ? analysis : undefined,
        candidates
      );
      if (!settled) {
        failed.push(item);
      }
    }
    return failed;
  }

  private async settleTurn(
    item: DeferredTurn,
    risks: Tier4Response[],
    analysis: LiveAnalysis | undefined,
    candidates: ClaimReference[]
  ) {
    const { revisions, alerts, correct } = this.options;
    const { utterance, attempt } = item;
    const { utteranceId } = utterance;
    const replacing = analysis?.corrections?.some(
      (target) =>
        candidates.includes(target) && revisions.hasVisibleWarning(target)
    );
    try {
      await revisions.retryWithdrawals(utterance, alerts);
      const findings = await this.route(utterance, risks, replacing);
      if (analysis?.corrections?.length) {
        if (replacing && revisions.snapshot(utteranceId).undelivered?.length) {
          return false;
        }
        await correct(utterance, analysis, candidates);
      }
      if (revisions.needsWithdrawal(utteranceId)) {
        await this.deferWithdrawal(item, findings);
        return false;
      }
      await this.recovered(item, findings);
      return true;
    } catch (error) {
      log.warn({ err: error }, "Delayed delivery unavailable");
      if (replacing && attempt + 1 < LAST_ATTEMPT) {
        await this.save(
          { ...item, attempt: attempt + 1 },
          "deferred",
          "delivery"
        );
      }
      return false;
    }
  }

  private async route(
    turn: Utterance,
    risks: Tier4Response[],
    replacing = false
  ) {
    const { signal, revisions, alerts } = this.options;
    const findings: Finding[] = [];
    for (const response of risks) {
      const alert = buildAlertFromTier4Response({
        response,
        triggerUtteranceId: turn.utteranceId,
        speaker: turn.speaker,
        topicId: turn.topicId,
      });
      if (
        !alert ||
        revisions.suppressed(alert) ||
        revisions.has(alert) ||
        signal.aborted
      ) {
        continue;
      }
      const receipt = deliveryReceipt(alert);
      if (!receipt) {
        throw new Error("Unverified recovery recipient");
      }
      // An ordinary late finding belongs in review. An active warning may
      // only be replaced after the replacement is actually published.
      if (replacing || alert.severity === "critical") {
        if (
          await revisions.publish(alerts, turn.sessionId, {
            ...alert,
            recovered: true,
          })
        ) {
          incrementCounter("pipeline.recovered_alerts_total");
        }
      } else {
        findings.push(reviewFinding(alert, receipt));
      }
    }
    return findings;
  }

  async idle() {
    while (this.writes.size) {
      await Promise.all(this.writes);
    }
    await this.lane.idle();
  }
  close() {
    this.lane.close();
    this.live.clear();
    this.history.length = 0;
  }
}
