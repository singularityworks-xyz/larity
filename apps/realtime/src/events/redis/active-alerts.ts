import {
  type AlertIssue,
  alertExpiryMs,
  newerIssue,
  parseAlertIssue,
} from "@larity/contracts/alerts";
import {
  type SpeakerIdentity,
  verifiedTeamSpeaker,
} from "@larity/contracts/speakers";
import { redis } from "@larity/db/redis";
import { incrementCounter } from "@larity/stt/metrics";
import type { AlertMessage } from "../../transport/alert-receipts";

interface ReplayAlert extends AlertMessage {
  category?: unknown;
  guardrail?: { id?: unknown };
  issue?: unknown;
  severity?: unknown;
  speaker?: SpeakerIdentity;
  timestamp?: unknown;
}

export interface ActiveAlert {
  audience?: string[];
  expiresAt: number;
  issue?: AlertIssue;
  issueKey?: string;
  message?: ReplayAlert;
  recipient?: string;
  retainUntil: number;
}

export interface ActiveAlertJournal {
  read(sessionId: string): Promise<ActiveAlert[]>;
  write(
    sessionId: string,
    recipient: string | undefined,
    message: ReplayAlert,
    audience?: string[]
  ): void;
}

const retentionMs = alertExpiryMs.critical;
const keyFor = (id: string) => `meeting.active_alerts.${id}`;

// Replace a withdrawn alert with its version metadata and discard its body.
// A late delivery retry cannot overwrite this entry or extend its lifetime.
const writeAlert = `
local id = ARGV[1]
local item = cjson.decode(ARGV[2])
local now = tonumber(ARGV[3])
local entries = redis.call('HGETALL', KEYS[1])
local count = 0
local oldest
local oldestAt = math.huge
local exists = false
for i = 1, #entries, 2 do
  local field = entries[i]
  local saved = cjson.decode(entries[i + 1])
  if saved.retainUntil <= now then
    redis.call('HDEL', KEYS[1], field)
  else
    count = count + 1
    if field == id then
      exists = true
      if item.message then return 0 end
      item.issueKey = saved.issueKey
      item.issue = saved.issue
    elseif saved.retainUntil < oldestAt then
      oldest = field
      oldestAt = saved.retainUntil
    end
  end
end
if not exists and count >= 64 and oldest then
  redis.call('HDEL', KEYS[1], oldest)
end
redis.call('HSET', KEYS[1], id, cjson.encode(item))
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]))
return 1
`;

function entryFor(
  recipient: string | undefined,
  message: ReplayAlert,
  audience: string[] | undefined,
  now: number
): ActiveAlert | undefined {
  const retainUntil = now + retentionMs;
  if (message.type === "alert_retracted") {
    return { recipient, expiresAt: now, retainUntil };
  }
  const severity = message.severity;
  if (
    !audience?.length ||
    typeof severity !== "string" ||
    !Object.hasOwn(alertExpiryMs, severity) ||
    (recipient && !verifiedTeamSpeaker(message.speaker, recipient))
  ) {
    return;
  }
  const timestamp =
    typeof message.timestamp === "number" &&
    Number.isSafeInteger(message.timestamp)
      ? Math.min(message.timestamp, now)
      : now;
  const expiresAt =
    timestamp + alertExpiryMs[severity as keyof typeof alertExpiryMs];
  if (expiresAt <= now) {
    return;
  }
  const issue = parseAlertIssue(message.issue);
  const issueKey =
    issue && message.category !== "information_risk"
      ? JSON.stringify([
          issue.id,
          message.category,
          message.guardrail?.id,
          recipient,
        ])
      : undefined;
  return {
    audience,
    expiresAt,
    issue,
    issueKey,
    message,
    recipient,
    retainUntil,
  };
}

export const activeAlertJournal: ActiveAlertJournal = {
  async read(sessionId) {
    if (redis.status !== "ready") {
      return [];
    }
    const entries = await redis.hvals(keyFor(sessionId));
    return entries.map((value) => JSON.parse(value) as ActiveAlert);
  },
  write(sessionId, recipient, message, audience) {
    if (redis.status !== "ready") {
      return;
    }
    const now = Date.now();
    const entry = entryFor(recipient, message, audience, now);
    if (!entry) {
      return;
    }
    redis
      .eval(
        writeAlert,
        1,
        keyFor(sessionId),
        JSON.stringify([message.id, recipient]),
        JSON.stringify(entry),
        now,
        retentionMs
      )
      .catch(() =>
        incrementCounter("realtime.alert_replay_write_failed_total")
      );
  },
};

export function activeAlertsFor(
  entries: ActiveAlert[],
  userId: string,
  now: number
) {
  const latest = new Map<string, AlertIssue>();
  for (const { audience, issue, issueKey, recipient, message } of entries) {
    if (
      issueKey &&
      issue &&
      (!recipient || recipient === userId) &&
      (!message || audience?.includes(userId))
    ) {
      const prior = latest.get(issueKey);
      if (!prior || newerIssue(issue, prior)) {
        latest.set(issueKey, issue);
      }
    }
  }
  return entries.filter(
    ({ audience, expiresAt, issue, issueKey, message, recipient }) =>
      message &&
      expiresAt > now &&
      (!recipient || recipient === userId) &&
      audience?.includes(userId) &&
      (!issueKey || latest.get(issueKey) === issue)
  );
}
