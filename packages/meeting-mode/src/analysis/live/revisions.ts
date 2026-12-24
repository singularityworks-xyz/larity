import type { Alert } from "../../alerts/types";
import { repair } from "../../transcript/utterances/endpoint";
import type { Utterance } from "../../transcript/utterances/types";
import type { Tier4AlertsPublisher } from "../engine-types";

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

type Entry = { alert: Alert; sent: Promise<void> } | null;
export class LiveRevisions {
  private readonly entries = new Map<string, Entry>();
  private closed = false;

  private put(id: string, value: Entry) {
    this.entries.set(id, value);
    if (this.entries.size > 64) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
  }
  superseded(id: string) {
    return this.entries.get(id) === null;
  }
  close() {
    this.closed = true;
    this.entries.clear();
  }

  async publish(pub: Tier4AlertsPublisher, sessionId: string, alert: Alert) {
    const id = alert.triggerUtteranceId;
    if (
      this.closed ||
      (this.superseded(id) && alert.category !== "information_risk")
    ) {
      return false;
    }
    const sent = Promise.resolve().then(() => pub.publish(sessionId, alert));
    this.put(id, { alert, sent });
    await sent;
    return !this.superseded(id);
  }

  async retract(pub: Tier4AlertsPublisher, prior: Utterance) {
    const id = prior.utteranceId;
    const entry = this.entries.get(id);
    if (this.closed || !pub.retract || entry === null) {
      return;
    }
    if (entry && entry.alert.category === "information_risk") {
      return;
    }
    this.put(id, null);
    if (!entry) {
      return;
    }
    await Promise.allSettled([entry.sent]);
    if (!this.closed) {
      await pub.retract(prior.sessionId, entry.alert);
    }
  }
}
