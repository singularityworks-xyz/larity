import type { Alert } from "../../alerts/types";
import { createMeetingModeLogger } from "../../logger";
import { sourceFor, speechSource } from "../../transcript/utterances/source";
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
  type Finding,
  missingDelivery,
  reviewFinding,
  sameDeliveryAudience,
} from "./checkpoints";
import { type ClaimReference, explicitRevision } from "./claim-index";
import { type EvidenceCheck, staleSilence } from "./evidence";
import type { LiveAnalysis } from "./live-analyzer";
import {
  buildRecoveryBatch,
  type DeferredTurn,
  LAST_ATTEMPT,
  LiveRecovery,
  type RecoveryBatch,
} from "./recovery";
import { scopedResponses } from "./review-decision";
import type { LiveRevisions } from "./revisions";
import { SignalJournal } from "./signal-journal";

const log = createMeetingModeLogger("recovery-session");
interface Options {
  alerts: Tier4AlertsPublisher;
  analyze: (
    utterance: Utterance,
    retryClaims?: DeferredTurn["retryClaims"],
    reviewProgress?: DeferredTurn["reviewProgress"]
  ) => Promise<
    | {
        analysis: LiveAnalysis;
        candidates: ClaimReference[];
        check: EvidenceCheck;
      }
    | undefined
  >;
  cooldownMs?: () => number;
  correct: (
    turn: Utterance,
    analysis: LiveAnalysis,
    candidates: ClaimReference[],
    check: EvidenceCheck
  ) => Promise<void>;
  currentSpeaker?: (turn: Utterance) => Utterance["speaker"];
  delayMs?: number;
  restoreSignal?: (key: string) => void;
  revisions: LiveRevisions;
  sessionId: string;
  signal: AbortSignal;
  store: AnalysisStore;
}

export type LiveResult = Pick<
  PipelineEvaluationResult,
  "dropped" | "dropReason" | "runTier4" | "tier4Outcome"
> & { retryClaims?: DeferredTurn["retryClaims"] };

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

function revisedSource(current: Utterance, local: Utterance) {
  const proof = sourceFor(local);
  const samples = (seconds: number) => Math.round(seconds * 16_000);
  if (
    proof &&
    current.revision === local.revision &&
    current.text === local.text &&
    current.timestamp === local.timestamp &&
    current.channel === local.channel &&
    current.speaker.speakerId === local.speaker.speakerId &&
    current.speaker.userId === local.speaker.userId &&
    samples(current.startOffset) === samples(local.startOffset) &&
    samples(current.duration) === samples(local.duration)
  ) {
    return { ...current, [speechSource]: proof };
  }
  return current;
}

function commonProgress(turns: DeferredTurn[]) {
  const progress = turns[0]?.reviewProgress;
  if (
    progress &&
    turns.every(
      (item) =>
        item.reviewProgress?.context === progress.context &&
        item.reviewProgress.page === progress.page
    )
  ) {
    return progress;
  }
}

export class RecoverySession {
  private readonly options: Options;
  private readonly lane: LiveRecovery;
  private readonly findings = new Map<string, Map<string, Finding>>();
  private readonly writes = new Set<Promise<void>>();
  private readonly live = new Set<string>();
  private restored?: Promise<void>;
  readonly history: Utterance[] = [];

  readonly signals?: SignalJournal;

  constructor(options: Options) {
    this.options = options;
    if (options.store.saveSignal) {
      this.signals = new SignalJournal(
        options.store.saveSignal,
        options.signal
      );
    }
    this.lane = new LiveRecovery({
      sessionId: options.sessionId,
      delayMs: options.delayMs,
      cooldownMs: options.cooldownMs,
      offline: (item) =>
        item.attempt >= LAST_ATTEMPT ||
        !!(item.sourceTextChanged && item.retryClaims) ||
        options.revisions.needsWithdrawal(item.utterance.utteranceId),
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
          .map(({ utterance, checkpoint, sourceTextChanged }) => ({
            sourceTextChanged,
            utterance,
            attempt: Math.max(1, checkpoint.attempt),
            retryClaims: checkpoint.retryClaims,
            reviewProgress: checkpoint.reviewProgress,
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
      for (const item of Object.values(row.checkpoint.signals ?? {})) {
        this.options.restoreSignal?.(item.key);
      }
    }
    this.history.push(...rows.slice(-48).map((r) => r.utterance));
    for (const { utterance, checkpoint, sourceTextChanged } of rows) {
      if (checkpoint.state === "deferred" || checkpoint.state === "pending") {
        if (checkpoint.outcome?.findings?.length) {
          this.findings.set(
            utterance.utteranceId,
            new Map(checkpoint.outcome.findings.map((f) => [f.id, f]))
          );
        }
        this.lane.defer({
          sourceTextChanged,
          utterance,
          attempt: Math.max(1, checkpoint.attempt),
          retryClaims: checkpoint.retryClaims,
          reviewProgress: checkpoint.reviewProgress,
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

  // A failed publish can coexist with a stale citation. Include the failed
  // routes without reopening successful siblings or changing their audiences.
  private retryClaims(id: string, result?: LiveResult) {
    const scope = result?.retryClaims;
    if (!scope?.length) {
      return;
    }
    const { undelivered } = this.options.revisions.snapshot(id);
    return [
      ...scope,
      ...(undelivered ?? []).map(({ claimIndex, category, targetUserId }) => ({
        claimIndex,
        category,
        targetUserId,
      })),
    ];
  }

  private async completeLive(
    utterance: Utterance,
    result?: LiveResult,
    reason?: string
  ) {
    if (this.options.signal.aborted || reason === "closed") {
      return;
    }
    const item = {
      utterance,
      attempt: 1,
      retryClaims: this.retryClaims(utterance.utteranceId, result),
    };
    if (result?.dropped) {
      await this.save(item, "filtered", result.dropReason);
      return;
    }
    // A later model omission cannot authorize a rejected audience change.
    if (this.options.revisions.hasAudienceConflict(utterance.utteranceId)) {
      await this.save(item, "unresolved", "replacement_audience");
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

  private checkpointOutcome(id: string, findings?: Finding[]) {
    const outcome = this.options.revisions.snapshot(id);
    const retained = this.findings.get(id);
    if (retained) {
      for (const route of outcome.delivered ?? []) {
        retained.delete(route.id);
      }
      outcome.findings = Array.from(retained.values());
    } else if (findings?.length) {
      outcome.findings = findings;
    }
    return outcome;
  }

  async resumeRevisedTurn(turn: Utterance) {
    const row = await this.options.store.reload?.(turn.utteranceId);
    if (
      !row ||
      this.options.signal.aborted ||
      row.utterance.sessionId !== this.options.sessionId ||
      row.utterance.utteranceId !== turn.utteranceId ||
      (row.utterance.revision ?? 1) < (turn.revision ?? 1) ||
      row.checkpoint.state !== "deferred" ||
      row.checkpoint.reason !== "revised_source"
    ) {
      return;
    }
    this.lane.defer({
      utterance: revisedSource(row.utterance, turn),
      attempt: row.checkpoint.attempt,
      retryClaims: row.checkpoint.retryClaims,
      sourceTextChanged: row.sourceTextChanged,
    });
  }

  private async refresh(item: DeferredTurn) {
    const { utterance } = item;
    const row = await this.options.store.reload?.(utterance.utteranceId);
    if (
      !row ||
      this.options.signal.aborted ||
      row.utterance.sessionId !== this.options.sessionId ||
      row.utterance.utteranceId !== utterance.utteranceId ||
      (row.utterance.revision ?? 1) <= (utterance.revision ?? 1) ||
      (row.checkpoint.state !== "pending" &&
        row.checkpoint.state !== "deferred")
    ) {
      return;
    }
    this.lane.refresh({
      utterance: row.utterance,
      attempt: Math.max(1, row.checkpoint.attempt),
      retryClaims: row.checkpoint.retryClaims ?? item.retryClaims,
      sourceTextChanged:
        row.sourceTextChanged || row.utterance.text !== utterance.text,
    });
  }

  private async save(
    { utterance, attempt, retryClaims, reviewProgress }: DeferredTurn,
    state: Checkpoint["state"],
    reason?: string,
    findings?: Finding[]
  ) {
    if (this.options.signal.aborted) {
      return false;
    }
    const checkpoint: Checkpoint = {
      version: 1,
      reviewProgress:
        state === "deferred" || reason === "retry_limit"
          ? reviewProgress
          : undefined,
      retryClaims:
        state === "deferred" || reason === "retry_limit"
          ? retryClaims
          : undefined,
      attempt,
      state,
      reason,
      outcome: this.checkpointOutcome(utterance.utteranceId, findings),
    };
    this.options.revisions.rememberFindings(
      utterance.utteranceId,
      checkpoint.outcome?.findings
    );
    for (const delay of [0, 40, 160]) {
      if (delay) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      if (this.options.signal.aborted) {
        return false;
      }
      try {
        if (await this.options.store.save(utterance, checkpoint)) {
          if (state !== "deferred") {
            this.findings.delete(utterance.utteranceId);
          }
          return true;
        }
        incrementCounter("pipeline.analysis_write_rejected_total");
        await this.refresh({ utterance, attempt, retryClaims });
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

  private async reserve(item: DeferredTurn) {
    if (item.sourceTextChanged && item.retryClaims) {
      await this.save(
        { ...item, attempt: item.attempt + 1 },
        "unresolved",
        "changed_retry_source"
      );
      return false;
    }
    if (item.attempt >= LAST_ATTEMPT) {
      // A different owner spent the final attempt and died before saving.
      await this.save(item, "unresolved", "retry_limit");
      return false;
    }
    return this.save(
      { ...item, attempt: item.attempt + 1 },
      "deferred",
      "recovering"
    );
  }

  private async process(batch: RecoveryBatch) {
    const reserved = await Promise.all(
      batch.turns.map((item) => this.reserve(item))
    );
    if (this.options.signal.aborted) {
      return [];
    }
    if (reserved.every(Boolean)) {
      return this.processReserved(batch);
    }
    // Do not send unclaimed speech to the provider or reuse its claim indexes.
    const failed: DeferredTurn[] = [];
    for (const [index, item] of batch.turns.entries()) {
      if (reserved[index]) {
        failed.push(
          ...(await this.processReserved(buildRecoveryBatch([item])))
        );
      }
    }
    return failed;
  }

  private async processReserved(batch: RecoveryBatch) {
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
    const retryClaims = batch.turns[0]?.retryClaims;
    if (retryClaims?.some((r) => !batch.claims[r.claimIndex])) {
      return batch.turns;
    }
    const decision = await analyze(
      batch.utterance,
      retryClaims,
      commonProgress(batch.turns)
    );
    if (signal.aborted) {
      return [];
    }
    if (!decision || decision.analysis.incomplete) {
      return this.saveProgress(batch, decision?.analysis.reviewProgress);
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
      const risks = scopedResponses(
        mapped.get(utterance.utteranceId) ?? [],
        item.retryClaims
      );
      if (!risks || staleSilence(analysis, risks, utterance, decision.check)) {
        failed.push(item);
        continue;
      }
      const settled = await this.settleTurn(
        item,
        risks,
        batch.turns.length === 1 && !retryClaims ? analysis : undefined,
        candidates,
        decision.check
      );
      if (!settled) {
        failed.push(item);
      }
    }
    return failed;
  }

  private saveProgress(
    batch: RecoveryBatch,
    reviewProgress?: DeferredTurn["reviewProgress"]
  ) {
    if (!reviewProgress) {
      return batch.turns;
    }
    return Promise.all(
      batch.turns.map(async (item) => {
        const next = { ...item, reviewProgress };
        const saved = await this.save(
          { ...next, attempt: item.attempt + 1 },
          "deferred",
          "policy_page"
        );
        return saved ? next : item;
      })
    );
  }

  private async settleTurn(
    item: DeferredTurn,
    risks: Tier4Response[],
    analysis: LiveAnalysis | undefined,
    candidates: ClaimReference[],
    check: EvidenceCheck
  ) {
    const { revisions, alerts, correct } = this.options;
    const { utterance, attempt } = item;
    const { utteranceId } = utterance;
    const targets =
      analysis?.corrections?.filter((t) => candidates.includes(t)) ?? [];
    const replacingLive = targets.some((t) => revisions.hasVisibleWarning(t));
    try {
      if (
        analysis?.corrections?.length &&
        !check(utterance, undefined, targets)
      ) {
        throw new Error("Stale recovery correction");
      }
      await revisions.retryWithdrawals(utterance, alerts);
      const findings = await this.route(
        utterance,
        risks,
        targets,
        replacingLive,
        check
      );
      const prior = revisions.snapshot(utteranceId);
      if (
        missingDelivery({ ...prior, findings }) ||
        (replacingLive && prior.undelivered?.length)
      ) {
        throw new Error("Unconfirmed alert delivery");
      }
      if (analysis?.corrections?.length) {
        await correct(utterance, analysis, candidates, check);
      }
      if (revisions.needsWithdrawal(utteranceId)) {
        await this.deferWithdrawal(item, findings);
        return false;
      }
      await this.recovered(item, findings);
      return true;
    } catch (error) {
      if (revisions.hasAudienceConflict(utteranceId)) {
        return this.save(
          { ...item, attempt: attempt + 1 },
          "unresolved",
          "replacement_audience"
        );
      }
      log.warn({ err: error }, "Delayed delivery unavailable");
      if (attempt + 1 < LAST_ATTEMPT) {
        await this.save(
          { ...item, attempt: attempt + 1 },
          "deferred",
          "delivery"
        );
      }
      return false;
    }
  }

  private async publishRecovered(
    sessionId: string,
    alert: Alert,
    response: Tier4Response
  ) {
    const { revisions, alerts } = this.options;
    if (
      await revisions.publish(
        alerts,
        sessionId,
        { ...alert, recovered: true },
        response
      )
    ) {
      incrementCounter("pipeline.recovered_alerts_total");
    }
  }

  private resolveRoute(
    turn: Utterance,
    response: Tier4Response,
    targets: ClaimReference[],
    failures: unknown[]
  ) {
    const { signal, revisions } = this.options;
    const prior = this.checkpointOutcome(turn.utteranceId);
    const alert = buildAlertFromTier4Response({
      prior,
      response,
      triggerUtteranceId: turn.utteranceId,
      speaker: this.options.currentSpeaker?.(turn) ?? turn.speaker,
      topicId: turn.topicId,
    });
    if (targets.length && !alert) {
      failures.push(new Error("Unconfirmed replacement route"));
      return;
    }
    if (!alert || revisions.suppressed(alert) || signal.aborted) {
      return;
    }
    const receipt = revisions.replacementReceipt(
      turn,
      targets,
      response,
      alert
    );
    if (!(receipt && sameDeliveryAudience(prior, receipt))) {
      failures.push(new Error("Unverified recovery recipient"));
      return;
    }
    if (revisions.has(alert)) {
      return;
    }
    return { alert, receipt };
  }

  private async route(
    turn: Utterance,
    risks: Tier4Response[],
    targets: ClaimReference[],
    replacingLive: boolean,
    check: EvidenceCheck
  ) {
    const { revisions } = this.options;
    const findings =
      this.findings.get(turn.utteranceId) ?? new Map<string, Finding>();
    // Each route has an independent receipt. Save successful siblings even
    // when another claim must retry, and never commit a partial replacement.
    const failures: unknown[] = [];
    for (const response of risks) {
      if (!check(turn, response)) {
        incrementCounter("pipeline.recovery_stale_comparison_total");
        failures.push(new Error("Stale recovery comparison"));
        continue;
      }
      const route = this.resolveRoute(turn, response, targets, failures);
      if (!route) {
        continue;
      }
      const { alert, receipt } = route;
      // An ordinary late finding belongs in review. An active warning may
      // only be replaced after the replacement is actually published.
      if (replacingLive || alert.severity === "critical") {
        await this.publishRecovered(turn.sessionId, alert, response).catch(
          (error: unknown) => {
            failures.push(error);
          }
        );
      } else {
        findings.set(receipt.id, reviewFinding(alert, receipt));
        this.findings.set(turn.utteranceId, findings);
      }
    }
    if (failures.length || revisions.hasAudienceConflict(turn.utteranceId)) {
      throw new AggregateError(failures, "Incomplete recovery delivery");
    }
    return Array.from(findings.values());
  }

  beginDrain() {
    this.lane.beginDrain();
  }

  async idle() {
    while (this.writes.size) {
      await Promise.all(this.writes);
    }
    await this.lane.idle();
    await this.signals?.flush();
  }
  close() {
    this.signals?.report();
    this.lane.close();
    this.live.clear();
    this.findings.clear();
    this.history.length = 0;
  }
}
