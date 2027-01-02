import assert from "node:assert/strict";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { refreshSessionCache } from "../../../apps/realtime/src/audio/session-cache";

const missingCache = /Session cache incomplete/;
export async function verifySessionCache() {
  const sessionId = crypto.randomUUID();
  const meetingId = crypto.randomUUID();
  const orgId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const session = redisKeys.meetingSession(sessionId);
  const mapping = redisKeys.meetingToSession(meetingId);
  const config = redisKeys.sessionConfig(sessionId);
  const context = redisKeys.meetingContext(sessionId);
  const grant = redisKeys.socketTicket(crypto.randomUUID());
  const keys = [session, mapping, config, context];
  const refresh = (host = userId) =>
    refreshSessionCache(sessionId, { meetingId, orgId }, host, () => true);
  const age = () => Promise.all(keys.map((k) => redis.expire(k, 120)));
  const fresh = async (key) => {
    const ttl = await redis.ttl(key);
    return ttl > 14_390 && ttl <= 14_400;
  };
  try {
    await redis.hset(session, {
      sessionId,
      meetingId,
      userId,
      status: "active",
    });
    await redis.set(mapping, sessionId);
    await redis.hset(config, "allowNameCustomization", "false");
    await redis.set(
      context,
      JSON.stringify({ version: 1, meetingId, orgId, sessionId })
    );
    await redis.set(grant, "fixture", "EX", 120);
    await age();
    await refresh("other");
    assert(!(await fresh(session)));
    await refresh();
    assert((await Promise.all(keys.map(fresh))).every(Boolean));
    assert.equal(await redis.hget(config, "allowNameCustomization"), "false");
    assert.equal(await redis.get(grant), "fixture");
    assert((await redis.ttl(grant)) <= 120);
    await redis.set(mapping, "replacement");
    await redis.set(
      context,
      JSON.stringify({ version: 1, meetingId, orgId: "other", sessionId })
    );
    await age();
    await redis.del(config);
    await assert.rejects(refresh(), missingCache);
    assert.equal(await redis.get(mapping), "replacement");
    assert(!(await fresh(mapping)));
    assert(!(await fresh(context)));
    assert.equal(await redis.ttl(config), -2);
    await redis.hset(session, "status", "ended");
    await age();
    await refresh();
    assert(!(await fresh(session)));
    console.log(
      "Verified live session retention, ticket expiry and mismatched room protection"
    );
  } finally {
    await redis.del(...keys, grant);
  }
}
