import type { Alert } from "../../alerts/types";
import { repair } from "../../transcript/utterances/endpoint";
import type { Utterance } from "../../transcript/utterances/types";
import type { Tier4AlertsPublisher } from "../engine-types";
import { ClaimIndex, type ClaimReference } from "./claim-index";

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
    current.sessionId === prior.sessionId &&
    prior.channel !== undefined &&
    prior.channel === current.channel &&
    current.timestamp > prior.timestamp &&
    gap >= -250 &&
    gap <= 15_000 &&
    !!current.speaker.userId &&
    current.speaker.userId === prior.speaker.userId &&
    current.speaker.type === prior.speaker.type &&
    current.speaker.confidence > 0 &&
    prior.speaker.confidence > 0
  );
}

interface Entry {
  alert: Alert;
  failed?: boolean;
  sent: Promise<void>;
  withdrawal?: Promise<void>;
}

export class LiveRevisions {
  readonly claims = new ClaimIndex();
  private readonly entries = new Map<string, Map<string, Entry>>();
  private readonly withdrawn = new Set<string>();
  private closed = false;

  superseded(id: string) {
    return this.withdrawn.has(id);
  }

  activeText(id: string, original: string) {
    return this.superseded(id) ? "" : this.claims.activeText(id, original);
  }

  close() {
    this.closed = true;
    this.entries.clear();
    this.withdrawn.clear();
    this.claims.close();
  }

  private suppressed(alert: Alert) {
    if (this.closed) {
      return true;
    }
    if (alert.category === "information_risk") {
      return false;
    }
    const { triggerUtteranceId: id, claimIndex } = alert;
    return (
      this.superseded(id) ||
      (claimIndex !== undefined && this.claims.retired(id, claimIndex))
    );
  }

  async publish(pub: Tier4AlertsPublisher, sessionId: string, alert: Alert) {
    if (this.suppressed(alert)) {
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
    const entry: Entry = { alert, sent };
    group.set(alert.id, entry);
    try {
      await sent;
    } catch (error) {
      entry.failed = true;
      throw error;
    }
    return !this.suppressed(alert);
  }

  private withdraw(
    pub: Tier4AlertsPublisher,
    sessionId: string,
    id: string,
    index?: number
  ) {
    const pending: Promise<void>[] = [];
    for (const entry of this.entries.get(id)?.values() ?? []) {
      if (
        entry.alert.category === "information_risk" ||
        (index !== undefined && entry.alert.claimIndex !== index)
      ) {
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
