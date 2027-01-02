import type { Lease } from "@larity/db/meeting-runtime";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { TTL } from "@larity/db/redis/ttl";

// The keys have no common Redis hash tag. Each check and expiry concerns
// a single key and never restores missing data, edits status or issues a grant.
const session = `
local row=redis.call("HMGET",KEYS[1],"sessionId","meetingId","userId","status")
if row[1]~=ARGV[2] or row[2]~=ARGV[3] or row[3]~=ARGV[4] then return 0 end
if row[4]~="active" and row[4]~="initializing" and row[4]~="paused" then return 0 end
return redis.call("EXPIRE",KEYS[1],ARGV[1])`;
const mapping = `
if redis.call("GET",KEYS[1])~=ARGV[2] then return 0 end
return redis.call("EXPIRE",KEYS[1],ARGV[1])`;
const config = `
if redis.call("HEXISTS",KEYS[1],"allowNameCustomization")==0 then return 0 end
return redis.call("EXPIRE",KEYS[1],ARGV[1])`;
const context = `
local raw=redis.call("GET",KEYS[1])
if not raw then return 0 end
local ok,data=pcall(cjson.decode,raw)
if not ok or type(data)~="table" or data.version~=1 or
   data.sessionId~=ARGV[2] or data.meetingId~=ARGV[3] or data.orgId~=ARGV[4] then return 0 end
return redis.call("EXPIRE",KEYS[1],ARGV[1])`;

export async function refreshSessionCache(
  id: string,
  lease: Lease,
  hostId: string,
  current: () => boolean
) {
  const ttl = TTL.MEETING_SESSION;
  const { meetingId, orgId } = lease;
  const valid = await redis.eval(
    session,
    1,
    redisKeys.meetingSession(id),
    ttl,
    id,
    meetingId,
    hostId
  );
  if (valid !== 1 || !current()) {
    return;
  }
  // Settle all three before allowing another attempt for this owner.
  const refreshed = await Promise.allSettled([
    redis.eval(mapping, 1, redisKeys.meetingToSession(meetingId), ttl, id),
    redis.eval(config, 1, redisKeys.sessionConfig(id), ttl),
    redis.eval(
      context,
      1,
      redisKeys.meetingContext(id),
      Math.min(ttl, TTL.MEETING_CONTEXT),
      id,
      meetingId,
      orgId
    ),
  ]);
  if (refreshed.some((r) => r.status === "rejected" || r.value !== 1)) {
    throw new Error("Session cache incomplete");
  }
}
