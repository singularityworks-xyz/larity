import { randomUUID } from "node:crypto";
import { redisKeys } from "@larity/db/redis/keys";
import { TTL } from "@larity/db/redis/ttl";
import type { Redis } from "ioredis";
import { LEDGER_SNAPSHOT_DEBOUNCE_MS } from "../env";
import { constraintChannel } from "../events/channels";
import { createMeetingModeLogger } from "../logger";
import type {
  Constraint,
  ConstraintHydrationResult,
  ConstraintInsertInput,
  ConstraintLedgerEvent,
  ConstraintType,
} from "./types";

const log = createMeetingModeLogger("constraint-ledger");

const SNAPSHOT_VERSION = 1;

interface ConstraintLedgerSnapshot {
  constraints: Constraint[];
  savedAt: number;
  sessionId: string;
  version: number;
}

export interface ConstraintLedgerOptions {
  idFactory?: () => string;
  now?: () => number;
  snapshotDebounceMs?: number;
}

export class ConstraintLedger {
  private readonly redis: Redis;
  private readonly sessionId: string;
  private readonly snapshotKey: string;
  private readonly updatesChannel: string;
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private readonly snapshotDebounceMs: number;
  private snapshotFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly constraints = new Map<string, Constraint>();
  private readonly indexByNormalizedValue = new Map<string, string>();

  constructor(
    redis: Redis,
    sessionId: string,
    options: ConstraintLedgerOptions = {}
  ) {
    this.redis = redis;
    this.sessionId = sessionId;
    this.snapshotKey = redisKeys.meetingConstraintLedger(sessionId);
    this.updatesChannel = constraintChannel(sessionId);
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? randomUUID;
    this.snapshotDebounceMs =
      options.snapshotDebounceMs ?? LEDGER_SNAPSHOT_DEBOUNCE_MS;
  }

  async insert(input: ConstraintInsertInput): Promise<Constraint> {
    const existingId = this.indexByNormalizedValue.get(
      constraintIndexKey(input.type, input.value)
    );
    if (existingId) {
      const existing = this.constraints.get(existingId);
      if (existing) {
        const mergedTopicIds = dedupeValues([
          ...existing.topicIds,
          ...(input.topicIds ?? []),
        ]);
        const mergedConfidence = Math.max(
          existing.confidence,
          input.confidence
        );
        const mergedConstraint: Constraint = {
          ...existing,
          severity: input.severity === "BLOCK" ? "BLOCK" : existing.severity,
          topicIds: mergedTopicIds,
          confidence: mergedConfidence,
          speaker: existing.speaker ?? input.speaker,
          utteranceId: existing.utteranceId ?? input.utteranceId,
          utteranceTimestamp: existing.utteranceId
            ? existing.utteranceTimestamp
            : input.utteranceTimestamp,
        };

        this.constraints.set(existing.id, mergedConstraint);
        await this.persistSnapshotAfterMutation();
        return mergedConstraint;
      }
    }

    const constraint: Constraint = {
      id: input.id ?? this.idFactory(),
      severity: input.severity,
      type: input.type,
      value: input.value.trim(),
      source: input.source,
      utteranceId: input.utteranceId,
      utteranceTimestamp: input.utteranceTimestamp,
      speaker: input.speaker,
      confidence: input.confidence,
      topicIds: dedupeValues(input.topicIds ?? []),
    };

    this.addToIndex(constraint);
    if (input.source === "meeting") {
      await this.publishConstraintEvent(constraint);
    }
    await this.persistSnapshotAfterMutation();
    return constraint;
  }

  async reviseUtterance(
    utteranceId: string,
    remaining: string,
    keep: (type: ConstraintType) => boolean
  ) {
    let changed = false;
    for (const c of [...this.constraints.values()]) {
      if (c.source !== "meeting" || c.utteranceId !== utteranceId) {
        continue;
      }
      changed = true;
      this.constraints.delete(c.id);
      this.indexByNormalizedValue.delete(constraintIndexKey(c.type, c.value));
      if (remaining && keep(c.type) && !this.findByValue(remaining, c.type)) {
        this.addToIndex({ ...c, value: remaining });
      }
    }
    if (changed) {
      await this.persistSnapshotAfterMutation();
    }
  }

  getAll(): Constraint[] {
    return [...this.constraints.values()].sort((left, right) =>
      left.value.localeCompare(right.value)
    );
  }

  size(): number {
    return this.constraints.size;
  }

  findByValue(value: string, type: ConstraintType): Constraint | undefined {
    const id = this.indexByNormalizedValue.get(constraintIndexKey(type, value));
    if (!id) {
      return;
    }
    return this.constraints.get(id);
  }

  async hydrateFromSnapshot(): Promise<ConstraintHydrationResult> {
    const snapshotPayload = await this.redis.get(this.snapshotKey);
    if (!snapshotPayload) {
      return { loaded: 0, skipped: 0 };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(snapshotPayload);
    } catch (error) {
      log.error(
        { err: error, sessionId: this.sessionId },
        "Failed to parse constraint ledger snapshot"
      );
      return { loaded: 0, skipped: 0 };
    }

    const snapshot = parsed as Partial<ConstraintLedgerSnapshot>;
    if (
      snapshot?.version !== SNAPSHOT_VERSION ||
      snapshot.sessionId !== this.sessionId ||
      !Array.isArray(snapshot.constraints)
    ) {
      return { loaded: 0, skipped: 0 };
    }

    this.clearInMemoryState();

    let loaded = 0;
    let skipped = 0;

    for (const serialized of snapshot.constraints) {
      try {
        const constraint = deserializeConstraint(serialized);
        this.addToIndex(constraint);
        loaded += 1;
      } catch {
        skipped += 1;
      }
    }

    return { loaded, skipped };
  }

  async deleteSnapshot(): Promise<void> {
    this.cancelSnapshotFlush();
    await this.redis.del(this.snapshotKey);
  }

  async flushPendingSnapshot(): Promise<void> {
    this.cancelSnapshotFlush();
    if (this.constraints.size === 0) {
      return;
    }
    await this.flushSnapshotNow();
  }

  closeInMemory(): void {
    this.cancelSnapshotFlush();
    this.clearInMemoryState();
  }

  private addToIndex(constraint: Constraint): void {
    this.constraints.set(constraint.id, constraint);
    this.indexByNormalizedValue.set(
      constraintIndexKey(constraint.type, constraint.value),
      constraint.id
    );
  }

  private cancelSnapshotFlush(): void {
    if (this.snapshotFlushTimer !== undefined) {
      clearTimeout(this.snapshotFlushTimer);
      this.snapshotFlushTimer = undefined;
    }
  }

  private async persistSnapshotAfterMutation(): Promise<void> {
    if (this.snapshotDebounceMs <= 0) {
      await this.flushSnapshotNow();
      return;
    }
    if (this.snapshotFlushTimer !== undefined) {
      return;
    }
    this.snapshotFlushTimer = setTimeout(() => {
      this.snapshotFlushTimer = undefined;
      this.flushSnapshotNow().catch((error) => {
        log.error(
          { err: error, sessionId: this.sessionId },
          "Constraint ledger snapshot flush failed"
        );
      });
    }, this.snapshotDebounceMs);
  }

  private async flushSnapshotNow(): Promise<void> {
    const snapshot: ConstraintLedgerSnapshot = {
      version: SNAPSHOT_VERSION,
      sessionId: this.sessionId,
      savedAt: this.now(),
      constraints: this.getAll(),
    };

    await this.redis.set(
      this.snapshotKey,
      JSON.stringify(snapshot),
      "EX",
      TTL.CONSTRAINT_LEDGER
    );
  }

  private async publishConstraintEvent(constraint: Constraint): Promise<void> {
    const event: ConstraintLedgerEvent = {
      type: "insert",
      sessionId: this.sessionId,
      timestamp: this.now(),
      constraint,
    };

    try {
      await this.redis.publish(this.updatesChannel, JSON.stringify(event));
    } catch (error) {
      log.error(
        { err: error, sessionId: this.sessionId, constraintId: constraint.id },
        "Failed to publish constraint ledger event"
      );
    }
  }

  private clearInMemoryState(): void {
    this.cancelSnapshotFlush();
    this.constraints.clear();
    this.indexByNormalizedValue.clear();
  }
}

function dedupeValues(values: string[]): string[] {
  return [...new Set(values)];
}

function normalizeConstraintValue(value: string): string {
  return value
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/g, "")
    .trim();
}

function constraintIndexKey(type: ConstraintType, value: string): string {
  return `${type}:${normalizeConstraintValue(value)}`;
}

function deserializeConstraint(candidate: unknown): Constraint {
  const value = candidate as Partial<Constraint>;
  if (!(value.id && value.type && value.value && value.source)) {
    throw new Error("Invalid constraint snapshot shape");
  }

  return {
    id: value.id,
    severity: value.severity,
    type: value.type,
    value: value.value,
    source: value.source,
    utteranceId: value.utteranceId,
    utteranceTimestamp: Number.isFinite(value.utteranceTimestamp)
      ? value.utteranceTimestamp
      : undefined,
    speaker: value.speaker,
    confidence: value.confidence ?? 0,
    topicIds: value.topicIds ?? [],
  };
}
