import { personalCategory } from "@larity/contracts/alerts";
import { type Alert, createAlert } from "../../alerts/types";
import { repair } from "../../transcript/utterances/endpoint";
import type { Utterance } from "../../transcript/utterances/types";
import type { Tier4AlertsPublisher } from "../engine-types";
import { sameRuleReceipt } from "../tiers/tier4/tier4-alert";
import type { Tier4Response } from "../types";
import {
  deliveryReceipt,
  type Finding,
  type Outcome,
  type Receipt,
  type StoredAnalysis,
  sameDeliveryAudience,
} from "./checkpoints";
import {
  ClaimIndex,
  type ClaimReference,
  matchesDestination,
  sameCorrectionOwner,
} from "./claim-index";

const severalClaims = /[.!?;।]\s+\S|\b(?:and|also|plus|but|aur)\b/iu;
const percentage = /%|\bper\s*cent\b/iu;
const number = /\d+(?:\.\d+)?/gu;

export function replaces(current: Utterance, prior: Utterance) {
  const gap = current.timestamp - prior.timestamp - prior.duration * 1000;
  const oldValues = prior.text.match(number);
  const values = current.text.match(number);
  return (
    repair.test(current.text) &&
    !severalClaims.test(prior.text) &&
    percentage.test(prior.text) &&
    percentage.test(current.text) &&
    oldValues?.length === 1 &&
    values?.length === 1 &&
    oldValues[0] !== values[0] &&
    sameCorrectionOwner(current, prior) &&
    matchesDestination(current.text, prior.text) &&
    current.timestamp > prior.timestamp &&
    gap >= -250 &&
    gap <= 15_000 &&
    !!current.speaker.userId &&
    current.speaker.userId === prior.speaker.userId
  );
}

function supportOf(id: string, r?: Tier4Response): Receipt["support"] {
  if (r?.assuranceClause !== undefined) {
    return {
      utteranceId: r.assuranceEvidenceId?.slice("utterance:".length) ?? id,
      claimIndex: r.assuranceClause,
    };
  }
  if (
    r?.evidenceClause !== undefined &&
    r.evidenceId?.startsWith("utterance:")
  ) {
    return {
      utteranceId: r.evidenceId.slice("utterance:".length),
      claimIndex: r.evidenceClause,
    };
  }
}
interface Entry {
  alert: Alert;
  failed?: boolean;
  sent: Promise<void>;
  support?: Receipt["support"];
  withdrawal?: Promise<void>;
}

export class LiveRevisions {
  readonly claims: ClaimIndex;
  private readonly entries = new Map<string, Map<string, Entry>>();
  // Preserve historical audience restrictions after a speaker is revoked.
  // These receipts cannot be used to send or retract a warning.
  private readonly withheld = new Map<
    string,
    Pick<Outcome, "delivered" | "undelivered">
  >();
  private readonly reviewRoutes = new Map<string, Receipt[]>();
  private readonly conflicts = new Set<string>();
  private readonly withdrawn = new Set<string>();
  private readonly corrected = new Map<string, ClaimReference[]>();
  private readonly pendingWithdrawals = new Map<
    string,
    Pick<Outcome, "findings" | "withdrawalRoutes">
  >();
  private closed = false;

  constructor(claims = new ClaimIndex()) {
    this.claims = claims;
  }

  superseded(id: string) {
    return this.withdrawn.has(id);
  }

  activeText(id: string, original: string) {
    return this.superseded(id) ? "" : this.claims.activeText(id, original);
  }

  close() {
    this.closed = true;
    this.entries.clear();
    this.withheld.clear();
    this.reviewRoutes.clear();
    this.conflicts.clear();
    this.withdrawn.clear();
    this.corrected.clear();
    this.pendingWithdrawals.clear();
    this.claims.close();
  }

  snapshot(id: string): Outcome {
    const withheld = this.withheld.get(id);
    const delivered = withheld?.delivered?.slice() ?? [];
    const undelivered = withheld?.undelivered?.slice() ?? [];
    for (const entry of this.entries.get(id)?.values() ?? []) {
      const route = deliveryReceipt(entry.alert);
      if (route && !(entry.failed && this.suppressed(entry.alert))) {
        (entry.failed ? undelivered : delivered).push(
          entry.support ? { ...route, support: entry.support } : route
        );
      }
    }
    const corrections = this.corrected
      .get(id)
      ?.map(({ utteranceId, claimIndex }) => ({ utteranceId, claimIndex }));
    const pending = this.pendingWithdrawals.get(id);
    return {
      withdrawalRoutes: pending?.withdrawalRoutes ?? this.withdrawalRoutes(id),
      delivered: delivered.length ? delivered : undefined,
      undelivered: undelivered.length ? undelivered : undefined,
      corrections,
      withdrawalPending: pending ? true : undefined,
      findings: pending?.findings,
    };
  }

  // An alert may reach a screen before its original checkpoint commits.
  // Keep the exact authorized routes with any unconfirmed correction.
  private withdrawalRoutes(id: string) {
    if (!this.pendingWithdrawals.has(id)) {
      return;
    }
    const routes: NonNullable<Outcome["withdrawalRoutes"]> = [];
    for (const { utteranceId, claimIndex } of this.corrected.get(id) ?? []) {
      for (const { alert, support } of this.affected(utteranceId, claimIndex)) {
        if (alert.category === "information_risk") {
          continue;
        }
        const route = deliveryReceipt(alert);
        if (route) {
          routes.push({
            ...route,
            utteranceId: alert.triggerUtteranceId,
            ...(support ? { support } : {}),
          });
        }
      }
    }
    return routes.length ? routes : undefined;
  }

  restore({ utterance, checkpoint }: StoredAnalysis) {
    const { utteranceId, speaker } = utterance;
    this.claims.remember(utterance);
    const outcome = checkpoint.outcome;
    this.rememberFindings(utteranceId, outcome?.findings);
    const withheld: Pick<Outcome, "delivered" | "undelivered"> = {};
    for (const route of outcome?.undelivered ?? []) {
      if (!this.restoreRoute(utteranceId, speaker, route, true)) {
        withheld.undelivered ??= [];
        withheld.undelivered.push(route);
      }
    }
    for (const route of outcome?.delivered ?? []) {
      if (!this.restoreRoute(utteranceId, speaker, route, false)) {
        withheld.delivered ??= [];
        withheld.delivered.push(route);
      }
    }
    if (withheld.undelivered || withheld.delivered) {
      this.withheld.set(utteranceId, withheld);
    }
    if (outcome?.corrections?.length) {
      // Resolve the whole batch before retiring anything. Removing a sibling
      // can otherwise break a tie in favor of an unverified receipt.
      const candidates = this.claims.candidates(utterance);
      for (const edit of outcome.corrections) {
        const target = candidates.find(
          (c) =>
            c.utteranceId === edit.utteranceId &&
            c.claimIndex === edit.claimIndex
        );
        if (target && this.claims.retire(target)) {
          this.noteCorrection(utterance, target);
        }
      }
    }
    if (outcome?.withdrawalPending) {
      this.restoreWithdrawals(utterance, outcome);
      this.pendingWithdrawals.set(utteranceId, {
        findings: outcome.findings,
        withdrawalRoutes: outcome.withdrawalRoutes,
      });
    }
  }

  private restoreWithdrawals(turn: Utterance, outcome: Outcome) {
    const targets = this.corrected.get(turn.utteranceId);
    for (const route of outcome.withdrawalRoutes ?? []) {
      const verified = targets?.some(
        (t) =>
          (t.utteranceId === route.utteranceId &&
            t.claimIndex === route.claimIndex) ||
          (route.support?.utteranceId === t.utteranceId &&
            route.support.claimIndex === t.claimIndex &&
            route.targetUserId === turn.speaker.userId &&
            !!route.targetUserId)
      );
      if (
        verified &&
        route.category !== "information_risk" &&
        !this.entries.get(route.utteranceId)?.has(route.id)
      ) {
        this.restoreRoute(route.utteranceId, turn.speaker, route, true);
      }
    }
  }

  private restoreRoute(
    utteranceId: string,
    speaker: Utterance["speaker"],
    route: Receipt,
    failed: boolean
  ) {
    const alert = createAlert({
      id: route.id,
      issue: route.issue,
      category: route.category,
      claimIndex: route.claimIndex,
      targetUserId: route.targetUserId,
      severity: "high",
      title: "",
      message: "",
      triggerUtteranceId: utteranceId,
      speaker,
      routing: personalCategory(route.category) ? "personal" : "shared",
    });
    if (
      !deliveryReceipt(alert) ||
      (alert.routing === "shared" && alert.targetUserId)
    ) {
      return false;
    }
    const group = this.entries.get(utteranceId) ?? new Map<string, Entry>();
    group.set(alert.id, {
      alert,
      sent: Promise.resolve(),
      failed,
      support: route.support,
    });
    this.entries.set(utteranceId, group);
    return true;
  }

  noteCorrection(turn: Utterance, target: ClaimReference) {
    const refs = this.corrected.get(turn.utteranceId) ?? [];
    if (
      !refs.some(
        (r) =>
          r.utteranceId === target.utteranceId &&
          r.claimIndex === target.claimIndex
      )
    ) {
      refs.push(target);
    }
    this.corrected.set(turn.utteranceId, refs);
    this.claims.update(target, turn);
  }

  withdrawalFailed(id: string, findings: Finding[] = []) {
    this.pendingWithdrawals.set(id, { findings });
  }
  needsWithdrawal(id: string) {
    return this.pendingWithdrawals.has(id);
  }

  async retryWithdrawals(turn: Utterance, pub: Tier4AlertsPublisher) {
    const pending = this.pendingWithdrawals.get(turn.utteranceId);
    if (!pending) {
      return;
    }
    const refs = this.corrected.get(turn.utteranceId);
    if (!(refs?.length && pub.retract)) {
      throw new Error("Missing verified withdrawal target or delivery path");
    }
    let attempted = 0;
    let invalidated = false;
    for (const ref of refs) {
      if (!this.claims.canRetry(ref, turn)) {
        invalidated = true;
        continue;
      }
      const sent = await this.withdraw(
        pub,
        turn.sessionId,
        ref.utteranceId,
        ref.claimIndex
      );
      attempted += sent.length;
    }
    // A verified sibling cannot settle a receipt whose speaker was revoked.
    // Keep the original routes across reservations and interrupted retries.
    const missing = pending.withdrawalRoutes?.some((route) => {
      const entry = this.entries.get(route.utteranceId)?.get(route.id);
      return (
        !entry?.withdrawal ||
        entry.alert.claimIndex !== route.claimIndex ||
        entry.alert.category !== route.category ||
        entry.alert.targetUserId !== route.targetUserId
      );
    });
    if (!attempted || missing || invalidated) {
      throw new Error("Unverified withdrawal route");
    }
    this.pendingWithdrawals.delete(turn.utteranceId);
    return pending.findings;
  }

  // Review-only warnings restrict the next audience, but must never be
  // restored as live deliveries. Keep only their receipt fields.
  rememberFindings(turnId: string, findings?: Finding[]) {
    if (findings?.length) {
      this.reviewRoutes.set(
        turnId,
        findings.map(({ id, category, claimIndex, targetUserId }) => ({
          id,
          category,
          claimIndex,
          targetUserId,
        }))
      );
    }
  }

  hasAudienceConflict(id: string) {
    return this.conflicts.has(id);
  }

  replacementReceipt(
    turn: Utterance,
    targets: ClaimReference[],
    response: Tier4Response,
    alert: Alert
  ) {
    const receipt = deliveryReceipt(alert);
    if (!receipt) {
      return;
    }
    // Partial decisions can withhold the correction link. A candidate can
    // restrict a rule's audience, never authorize a withdrawal.
    const sources =
      response.guardrail && !targets.length
        ? this.claims.candidates(turn)
        : targets;
    for (const { utteranceId, claimIndex } of sources) {
      const prior = this.snapshot(utteranceId);
      if (!response.guardrail) {
        if (!sameDeliveryAudience(prior, { ...receipt, claimIndex })) {
          return;
        }
        continue;
      }
      const history = [
        prior.delivered,
        prior.undelivered,
        this.reviewRoutes.get(utteranceId),
      ];
      // Do not transfer an unrelated sibling's permission to this rule.
      const conflict = history.some((routes) =>
        routes?.some(
          (route) =>
            route.claimIndex === claimIndex &&
            (route.targetUserId !== receipt.targetUserId ||
              personalCategory(route.category) !==
                personalCategory(receipt.category)) &&
            sameRuleReceipt(utteranceId, route, response)
        )
      );
      if (conflict) {
        this.conflicts.add(turn.utteranceId);
        return;
      }
    }
    return receipt;
  }

  private *affected(id: string, index?: number) {
    for (const [trigger, group] of this.entries) {
      for (const entry of group.values()) {
        const support = entry.support;
        if (
          (trigger === id &&
            (index === undefined || entry.alert.claimIndex === index)) ||
          (support?.utteranceId === id &&
            (index === undefined || support.claimIndex === index))
        ) {
          yield entry;
        }
      }
    }
  }

  hasVisibleWarning(target: ClaimReference) {
    return Array.from(
      this.affected(target.utteranceId, target.claimIndex)
    ).some(
      // A rejected publish may already be visible to one recipient.
      ({ alert }) =>
        alert.category !== "information_risk" && !this.suppressed(alert)
    );
  }

  has(alert: Alert) {
    const existing = this.entries.get(alert.triggerUtteranceId)?.get(alert.id);
    return !!existing && !existing.failed;
  }

  suppressed(
    alert: Alert,
    support = this.entries.get(alert.triggerUtteranceId)?.get(alert.id)?.support
  ) {
    if (this.closed) {
      return true;
    }
    if (alert.category === "information_risk") {
      return false;
    }
    const { triggerUtteranceId: id, claimIndex } = alert;
    return (
      !!(
        support &&
        (this.superseded(support.utteranceId) ||
          this.claims.retired(support.utteranceId, support.claimIndex))
      ) ||
      this.superseded(id) ||
      (claimIndex !== undefined && this.claims.retired(id, claimIndex))
    );
  }

  async publish(
    pub: Tier4AlertsPublisher,
    sessionId: string,
    alert: Alert,
    response?: Tier4Response
  ) {
    const support = supportOf(alert.triggerUtteranceId, response);
    if (this.suppressed(alert, support)) {
      return false;
    }
    const id = alert.triggerUtteranceId;
    const group = this.entries.get(id) ?? new Map<string, Entry>();
    this.entries.set(id, group);
    const existing = group.get(alert.id);
    if (existing && !existing.failed) {
      await existing.sent;
      return false;
    }
    // Register in the same tick so a faster correction can wait for every route.
    const sent = Promise.resolve().then(() =>
      this.closed ? undefined : pub.publish(sessionId, alert)
    );
    const entry: Entry = { alert, sent, support };
    group.set(alert.id, entry);
    try {
      await sent;
    } catch (error) {
      entry.failed = true;
      throw error;
    }
    return !(entry.withdrawal || this.suppressed(alert));
  }

  private withdraw(
    pub: Tier4AlertsPublisher,
    sessionId: string,
    id: string,
    index?: number
  ) {
    const pending: Promise<void>[] = [];
    for (const entry of this.affected(id, index)) {
      if (entry.alert.category === "information_risk") {
        continue;
      }
      // A failed publish may have reached one of several recipients.
      entry.withdrawal ??= Promise.allSettled([entry.sent])
        .then(async () => {
          if (!this.closed) {
            await pub.retract?.(sessionId, entry.alert);
          }
        })
        .catch((error) => {
          entry.withdrawal = undefined;
          throw error;
        });
      pending.push(entry.withdrawal);
    }
    return Promise.all(pending);
  }

  async correct(
    pub: Tier4AlertsPublisher,
    sessionId: string,
    target: ClaimReference
  ) {
    if (this.closed || !pub.retract) {
      return false;
    }
    const changed = this.claims.retire(target);
    if (changed || this.claims.retired(target.utteranceId, target.claimIndex)) {
      await this.withdraw(
        pub,
        sessionId,
        target.utteranceId,
        target.claimIndex
      );
    }
    return changed;
  }

  async retract(pub: Tier4AlertsPublisher, prior: Utterance) {
    if (this.closed || !pub.retract) {
      return;
    }
    const id = prior.utteranceId;
    this.withdrawn.add(id);
    await this.withdraw(pub, prior.sessionId, id);
  }
}
