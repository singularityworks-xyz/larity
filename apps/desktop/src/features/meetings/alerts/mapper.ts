import {
  type AlertGuardrail,
  alertAcknowledgement,
  alertPriority,
  parseAlertIssue,
  personalCategory,
} from "@larity/contracts/alerts";
import { verifiedTeamSpeaker } from "@larity/contracts/speakers";
import type {
  AlertCategory,
  AlertRouting,
  AlertSeverity,
  MeetingAlert,
} from "./types";

function extractString(
  data: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    if (typeof data[key] === "string") {
      return data[key] as string;
    }
  }
  return "";
}

function extractNumber(
  data: Record<string, unknown>,
  fallback: number,
  ...keys: string[]
): number {
  for (const key of keys) {
    const val = data[key];
    if (typeof val === "number") {
      return val;
    }
  }
  return fallback;
}

function extractBoolean(
  data: Record<string, unknown>,
  ...keys: string[]
): boolean {
  for (const key of keys) {
    if (typeof data[key] === "boolean") {
      return data[key] as boolean;
    }
  }
  return false;
}

interface Recipient {
  sessionId: string;
  userId: string;
}

function guardrailFrom(data: unknown): AlertGuardrail | undefined {
  if (!data || typeof data !== "object") {
    return;
  }
  const { id, name, scope, severity, ruleType, clientId } = data as Record<
    string,
    unknown
  >;
  if (
    typeof id !== "string" ||
    !id ||
    typeof name !== "string" ||
    !name ||
    typeof ruleType !== "string"
  ) {
    return;
  }
  if (severity !== "INFO" && severity !== "WARNING" && severity !== "BLOCK") {
    return;
  }
  if (scope === "organization" && clientId === null) {
    return { id, name, scope, severity, ruleType, clientId };
  }
  if (scope === "client" && typeof clientId === "string" && clientId) {
    return { id, name, scope, severity, ruleType, clientId };
  }
}

const categories = new Set(Object.keys(alertPriority));

function authorized(
  data: Record<string, unknown>,
  recipient: Recipient,
  category: string
) {
  if (!(recipient.sessionId && categories.has(category))) {
    return false;
  }
  if (
    (data.grouped || data.sessionId !== undefined) &&
    data.sessionId !== recipient.sessionId
  ) {
    return false;
  }
  if (data.targetUserId && data.targetUserId !== recipient.userId) {
    return false;
  }
  if (!personalCategory(category) && data.routing !== "personal") {
    return true;
  }
  const speaker = data.speaker as Record<string, unknown> | undefined;
  return (
    data.routing === "personal" &&
    !!recipient.userId &&
    data.targetUserId === recipient.userId &&
    verifiedTeamSpeaker(speaker, recipient.userId)
  );
}

function parseSeverity(raw: string): AlertSeverity {
  const normalized = raw.toLowerCase();
  if (["critical", "error", "danger", "fatal"].includes(normalized)) {
    return "critical";
  }
  if (["high"].includes(normalized)) {
    return "high";
  }
  if (["medium", "warning", "warn"].includes(normalized)) {
    return "medium";
  }
  return "low";
}

function parseRouting(raw: string, isShared: boolean): AlertRouting {
  if (raw === "shared" || raw === "personal" || raw === "both") {
    return raw as AlertRouting;
  }
  return isShared ? "shared" : "personal";
}

export function mapBackendAlertToMeetingAlert(
  data: Record<string, unknown>,
  recipient: Recipient
): MeetingAlert | null {
  const id = extractString(data, "alertId", "id");
  if (!id) {
    return null;
  }

  const rawCategory = extractString(data, "category", "alertType");
  if (!authorized(data, recipient, rawCategory)) {
    return null;
  }
  const rawSeverity = extractString(data, "severity", "level");
  const rawRouting = extractString(data, "routing");
  const isShared =
    extractBoolean(data, "isShared", "shared") ||
    rawRouting === "shared" ||
    rawRouting === "both";
  const routing = parseRouting(rawRouting, isShared);

  const speakerObj =
    typeof data.speaker === "object" && data.speaker !== null
      ? (data.speaker as Record<string, unknown>)
      : null;

  const speakerName = speakerObj
    ? extractString(speakerObj, "name")
    : extractString(data, "speakerName", "speaker");

  const speakerTypeRaw = speakerObj
    ? extractString(speakerObj, "type").toUpperCase()
    : extractString(data, "speakerType", "speakerRole").toUpperCase();

  const speakerType =
    speakerTypeRaw === "TEAM" || speakerTypeRaw === "EXTERNAL"
      ? speakerTypeRaw
      : undefined;

  const reasoning = extractString(data, "reasoning");
  const surfaceReason = extractString(data, "surfaceReason", "reason");

  const evidenceObj =
    data.evidence && typeof data.evidence === "object"
      ? (data.evidence as Record<string, unknown>)
      : null;
  let evidence: { utterance: string; reasoning: string } | undefined;
  if (evidenceObj) {
    evidence = {
      utterance: extractString(evidenceObj, "utterance"),
      reasoning: extractString(evidenceObj, "reasoning") || reasoning,
    };
  } else if (reasoning) {
    evidence = { utterance: "", reasoning };
  }

  return {
    id,
    category: rawCategory as AlertCategory,
    deliveryId: alertAcknowledgement(data)?.deliveryId,
    dualUrgent: data.grouped === true && data.dualUrgent === true,
    grouped: data.grouped === true,
    issue: data.grouped === true ? parseAlertIssue(data.issue) : undefined,
    guardrail: guardrailFrom(data.guardrail),
    recovered: data.recovered === true,
    replayUntil:
      data.grouped === true &&
      typeof data.replayUntil === "number" &&
      Number.isSafeInteger(data.replayUntil)
        ? data.replayUntil
        : undefined,
    severity: parseSeverity(rawSeverity),
    title: extractString(data, "title", "summary", "message") || "Alert",
    message: extractString(data, "message", "description") || "",
    surfaceReason,
    suggestion: extractString(data, "suggestion", "action"),
    speakerName,
    speakerType,
    routing,
    isShared,
    timestamp: extractNumber(data, Date.now(), "timestamp", "ts"),
    confidence: extractNumber(data, 0.9, "confidence", "score"),
    triggerTier: (() => {
      const raw = extractNumber(data, 1, "triggerTier", "tier");
      return [1, 2, 3, 4].includes(raw) ? (raw as 1 | 2 | 3 | 4) : 1;
    })(),
    evidence,
  };
}
