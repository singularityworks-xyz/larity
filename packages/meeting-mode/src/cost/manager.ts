import type Redis from "ioredis";
import { COST_CAP_CACHE_TTL_MS } from "../env";
import { createMeetingModeLogger } from "../logger";

const log = createMeetingModeLogger("cost-manager");

const COST_KEY_PREFIX = "meeting:cost:";

const MODEL_PRICING: Record<string, { inputRate: number; outputRate: number }> =
  {
    "@cf/cloudflare/clef-flash": { inputRate: 0.038, outputRate: 0 },
    "gemini-3.1-flash-lite": { inputRate: 0.25, outputRate: 1.5 },
    "gemini-3.5-flash-lite": { inputRate: 0.3, outputRate: 2.5 },
    "gemini-pro": { inputRate: 1.25, outputRate: 1.25 },
    "muse-ember-1.1": { inputRate: 0.07, outputRate: 0.35 },
    "gpt-oss-120b": { inputRate: 0.21, outputRate: 0.79 },
    "openai/gpt-oss-120b": { inputRate: 0.21, outputRate: 0.79 },
    "gemini-2.5-flash": { inputRate: 0.3, outputRate: 2.5 },
    "llama-3.3-70b": { inputRate: 0.85, outputRate: 1.2 },
    "llama3.1-8b": { inputRate: 0.1, outputRate: 0.1 },
  };

function normalizeModelKey(model: string): string {
  const slash = model.indexOf("/");
  return slash >= 0 ? model.slice(slash + 1) : model;
}

export function hasPricingForModel(model: string): boolean {
  return model in MODEL_PRICING || normalizeModelKey(model) in MODEL_PRICING;
}

function pricingForModel(model: string): {
  inputRate: number;
  outputRate: number;
} {
  return (
    MODEL_PRICING[model] ??
    MODEL_PRICING[normalizeModelKey(model)] ??
    MODEL_PRICING["gemini-3.1-flash-lite"] ?? {
      inputRate: 0.075,
      outputRate: 0.075,
    }
  );
}

const SESSION_COST_LIMIT = 2.0;
const WARNING_THRESHOLD = 1.6;

export const SPECULATIVE_COST_TRACK = "tier2_speculative";

export interface RecordCostOptions {
  trackAs?: string;
}

export interface CostManagerOptions {
  hotCacheTtlMs?: number;
}

// Each owner reports cumulative usage. Retrying a lost acknowledgement or
// receiving reports out of order adds only the previously unseen part.
const reconcileCost = `
local previous=tonumber(redis.call('GET',KEYS[2]) or '0')
local current=tonumber(ARGV[1])
if current>previous then
  redis.call('INCRBYFLOAT',KEYS[1],current-previous)
  redis.call('SET',KEYS[2],ARGV[1],'EX',86400)
  redis.call('EXPIRE',KEYS[1],86400)
end
return redis.call('GET',KEYS[1]) or '0'
`;

const REDIS_ERROR_THRESHOLD = 3;
const REDIS_COOLDOWN_MS = 30_000;

interface CostReport {
  amount: number;
  writer: string;
}

export class CostManager {
  private readonly redis: Redis | null;
  private readonly reported = new Map<string, CostReport>();
  private readonly costs = new Map<string, number>();
  private readonly trackedCosts = new Map<string, number>();
  private readonly sessionTracks = new Map<string, Set<string>>();
  private readonly sessionRedisDisabled = new Map<string, number | true>();
  private readonly sessionRedisErrors = new Map<string, number>();
  private readonly hotCacheTtlMs: number;
  private readonly hotCostReads = new Map<
    string,
    { value: number; readAt: number }
  >();

  constructor(redis?: Redis, options: CostManagerOptions = {}) {
    this.redis = redis ?? null;
    this.hotCacheTtlMs = options.hotCacheTtlMs ?? COST_CAP_CACHE_TTL_MS;
  }

  async primeSessionCost(sessionId: string): Promise<void> {
    const fresh = await this.readSessionCostUncached(sessionId);
    this.hotCostReads.set(sessionId, {
      value: fresh,
      readAt: Date.now(),
    });
    this.costs.set(sessionId, fresh);
  }

  private hotCacheValid(sessionId: string): number | undefined {
    const row = this.hotCostReads.get(sessionId);
    if (!row) {
      return;
    }
    if (Date.now() - row.readAt > this.hotCacheTtlMs) {
      return;
    }
    return row.value;
  }

  private setHotCost(sessionId: string, value: number): void {
    this.hotCostReads.set(sessionId, { value, readAt: Date.now() });
  }

  private redisAvailableForSession(sessionId: string): boolean {
    if (!this.redis) {
      return false;
    }
    if (this.sessionRedisDisabled.get(sessionId)) {
      const disabledUntil = this.sessionRedisDisabled.get(sessionId);
      if (typeof disabledUntil === "number" && Date.now() < disabledUntil) {
        return false;
      }
      if (typeof disabledUntil === "boolean") {
        return false;
      }
    }
    return true;
  }

  private recordRedisError(sessionId: string): void {
    const count = (this.sessionRedisErrors.get(sessionId) ?? 0) + 1;
    this.sessionRedisErrors.set(sessionId, count);
    if (count >= REDIS_ERROR_THRESHOLD) {
      this.sessionRedisDisabled.set(sessionId, Date.now() + REDIS_COOLDOWN_MS);
      this.sessionRedisErrors.delete(sessionId);
      log.warn(
        { sessionId, errorCount: count, cooldownMs: REDIS_COOLDOWN_MS },
        "Redis errors exceeded threshold, disabling Redis for session until cooldown expires"
      );
    } else {
      log.warn(
        { sessionId, errorCount: count, threshold: REDIS_ERROR_THRESHOLD },
        "Redis error, will retry"
      );
    }
  }

  private async readSessionCostUncached(sessionId: string): Promise<number> {
    const redis = this.redis;
    if (redis && this.redisAvailableForSession(sessionId)) {
      try {
        const val = await redis.get(`${COST_KEY_PREFIX}${sessionId}`);
        const local = this.costs.get(sessionId) ?? 0;
        const parsed = Number(val);
        return Number.isFinite(parsed) ? Math.max(local, parsed) : local;
      } catch (error) {
        log.error(
          { err: error, sessionId },
          "Failed to get session cost from Redis"
        );
        this.recordRedisError(sessionId);
      }
    }

    return this.costs.get(sessionId) ?? 0;
  }

  _seedCost(sessionId: string, cost: number): void {
    this.costs.set(sessionId, cost);
    this.hotCostReads.set(sessionId, { value: cost, readAt: Date.now() });
  }

  async connect(): Promise<void> {
    if (this.redis && !this.redis.status?.startsWith("ready")) {
      try {
        await this.redis.connect();
      } catch {
        log.warn("Failed to connect CostManager to Redis — using in-memory");
      }
    }
  }

  private accrue(key: string, cost: number) {
    // Redis remembers the last cumulative amount even after a local close.
    // Reopening a meeting on this worker starts a new cumulative series.
    const previous = this.reported.get(key);
    const next = {
      writer: previous?.writer ?? crypto.randomUUID(),
      amount: (previous?.amount ?? 0) + cost,
    };
    this.reported.set(key, next);
    return next;
  }

  private reconcile(redis: Redis, key: string, { amount, writer }: CostReport) {
    const totalKey = COST_KEY_PREFIX + key;
    return redis.eval(
      reconcileCost,
      2,
      totalKey,
      `${totalKey}:writer:${writer}`,
      String(amount)
    );
  }

  async recordCost(
    sessionId: string,
    promptTokens: number,
    completionTokens: number,
    model: string,
    options: RecordCostOptions = {}
  ): Promise<number> {
    if (promptTokens <= 0 && completionTokens <= 0) {
      return this.getSessionCost(sessionId);
    }

    const pricing = pricingForModel(model);
    const cost =
      (promptTokens * pricing.inputRate +
        completionTokens * pricing.outputRate) /
      1_000_000;

    const redis = this.redis;
    const report = this.accrue(sessionId, cost);
    // Register every bucket before I/O so a concurrent close sees them all.
    const tracked = options.trackAs
      ? this.addTrackedCost(sessionId, options.trackAs, cost)
      : undefined;
    let total = this.addInMemoryCost(sessionId, cost);
    if (redis && this.redisAvailableForSession(sessionId)) {
      try {
        const stored = await this.reconcile(redis, sessionId, report);
        log.info(
          {
            sessionId,
            promptTokens,
            completionTokens,
            model,
            cost,
            totalCost: Number(stored),
          },
          "Cost recorded"
        );
        const numTotal = Math.max(
          Number(stored),
          this.costs.get(sessionId) ?? total
        );
        if (this.reported.get(sessionId)?.writer === report.writer) {
          this.costs.set(sessionId, numTotal);
          this.setHotCost(sessionId, numTotal);
        }
        total = numTotal;
      } catch (error) {
        log.error({ err: error, sessionId }, "Failed to record cost to Redis");
        if (this.reported.get(sessionId)?.writer === report.writer) {
          this.recordRedisError(sessionId);
        }
      }
    }
    await tracked;
    return total;
  }

  private addInMemoryCost(sessionId: string, cost: number): number {
    const current = this.costs.get(sessionId) ?? 0;
    const total = current + cost;
    this.costs.set(sessionId, total);
    this.setHotCost(sessionId, total);
    return total;
  }

  private async addTrackedCost(
    sessionId: string,
    track: string,
    cost: number
  ): Promise<void> {
    const key = `${sessionId}:${track}`;
    let tracks = this.sessionTracks.get(sessionId);
    if (!tracks) {
      tracks = new Set();
      this.sessionTracks.set(sessionId, tracks);
    }
    tracks.add(track);
    const report = this.accrue(key, cost);
    this.trackedCosts.set(key, (this.trackedCosts.get(key) ?? 0) + cost);

    const redis = this.redis;
    if (redis && this.redisAvailableForSession(sessionId)) {
      try {
        const stored = await this.reconcile(redis, key, report);
        if (this.reported.get(key)?.writer === report.writer) {
          this.trackedCosts.set(
            key,
            Math.max(Number(stored), this.trackedCosts.get(key) ?? 0)
          );
        }
        return;
      } catch (error) {
        // Deliberately not recordRedisError: the main path already reflects
        // Redis health, and a tracked-only failure must not poison it.
        log.warn(
          { err: error, sessionId, track },
          "Failed to record tracked cost to Redis — using in-memory"
        );
      }
    }
  }

  async getTrackedCost(sessionId: string, track: string): Promise<number> {
    const key = `${sessionId}:${track}`;
    const redis = this.redis;
    if (redis && this.redisAvailableForSession(sessionId)) {
      try {
        const val = await redis.get(`${COST_KEY_PREFIX}${key}`);
        if (val !== null) {
          const parsed = Number.parseFloat(val);
          if (Number.isFinite(parsed)) {
            return Math.max(parsed, this.trackedCosts.get(key) ?? 0);
          }
        }
      } catch {
        // Fall through to the in-memory mirror.
      }
    }
    return this.trackedCosts.get(key) ?? 0;
  }

  async getSessionCost(sessionId: string): Promise<number> {
    const cached = this.hotCacheValid(sessionId);
    if (cached !== undefined) {
      return cached;
    }

    const loaded = await this.readSessionCostUncached(sessionId);
    this.setHotCost(sessionId, loaded);
    return loaded;
  }

  isWarningMode(cost: number): boolean {
    return cost >= WARNING_THRESHOLD;
  }

  isHardCapReached(cost: number): boolean {
    return cost >= SESSION_COST_LIMIT;
  }

  async closeSession(sessionId: string): Promise<void> {
    const tracks = this.sessionTracks.get(sessionId);
    const keys = [
      sessionId,
      ...Array.from(tracks ?? [], (track) => `${sessionId}:${track}`),
    ];
    const writes: Promise<unknown>[] = [];
    for (const key of keys) {
      const report = this.reported.get(key);
      this.reported.delete(key);
      if (this.redis && report) {
        writes.push(
          this.reconcile(this.redis, key, report).catch((err: unknown) =>
            log.error({ err, sessionId }, "Final usage reconciliation failed")
          )
        );
      }
    }
    if (tracks) {
      for (const track of tracks) {
        this.trackedCosts.delete(`${sessionId}:${track}`);
      }
      this.sessionTracks.delete(sessionId);
    }
    this.costs.delete(sessionId);
    this.sessionRedisDisabled.delete(sessionId);
    this.sessionRedisErrors.delete(sessionId);
    this.hotCostReads.delete(sessionId);
    await Promise.all(writes);
  }
}
