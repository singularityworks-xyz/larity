import type { AlertGuardrail } from "@larity/contracts/alerts";
import type { AlertCategory, AlertSeverity } from "../../alerts/types";
import type {
  Constraint,
  PreloadedContextPayload,
  PreloadedPolicyGuardrail,
} from "../../constraint/types";
import type { SpeakerIdentity } from "../../transcript/utterances/types";

import { followUpCue } from "./follow-up";

const terms = /[\p{L}\p{M}\p{N}]+/gu;
const trailingPlural = /s$/u;
const promise =
  /\b(?:promis(?:e[sd]?|ing)|guarantee[ds]?|commit(?:ment)?s?|pledge[ds]?|unconditional(?:ly)?)\b/iu;
const disclosure =
  /\b(?:disclos(?:e|ure)|passwords?|confidential|social security numbers?|api keys?|access tokens?|personal data|pii|credentials?)\b/iu;
const tone =
  /\b(?:aggressive tone|aggressive language|insults?|verbal abuse|profanity|swearing)\b/iu;
const coercion = /\b(?:ultimatum|coercion|pressure tactics?)\b/iu;
const sensitive =
  /\b(?:disclos(?:ed|es|ing)|restricted data|secrets?|sensitive (?:data|information)|discounts?|waiv(?:e[sd]?|ing)|refunds?|liability|penalt(?:y|ies)|(?:i|we)(?:['’]ll| will) (?:pay|ship|deliver|provide|include|add|complete|cover|sign|send|share|commit))\b/iu;

function matchesKeyword(rule: PreloadedPolicyGuardrail, normalized: string) {
  return rule.keywords?.some(
    (k) => k.trim() && normalized.includes(k.toLowerCase().trim())
  );
}

// This hint protects a queued decision. Only validated evidence may raise an alert.
export function isTimeSensitive(
  text: string,
  payload: PreloadedContextPayload | null
) {
  if (
    promise.test(text) ||
    disclosure.test(text) ||
    sensitive.test(text) ||
    followUpCue(text)
  ) {
    return true;
  }
  const normalized = text.toLowerCase();
  return !!payload?.activePolicyGuardrails.some(
    (rule) =>
      rule.isActive !== false &&
      (rule.clientId === null || rule.clientId === payload.clientId) &&
      matchesKeyword(rule, normalized)
  );
}

const stop = new Set(
  "the this that please give you they and never not only with without for will should must shall over before after more than from our may have permission any are approved required allow always".split(
    " "
  )
);

function tokens(text: string) {
  const result = new Set<string>();
  for (const term of text.toLowerCase().match(terms) ?? []) {
    if (term.length > 2 && !stop.has(term)) {
      result.add(term.replace(trailingPlural, ""));
    }
  }
  return result;
}

function overlap(a: Set<string>, b: Set<string>) {
  let score = 0;
  for (const key of a) {
    if (b.has(key)) {
      score++;
    }
  }
  return score;
}

function metadata(rule: PreloadedPolicyGuardrail): AlertGuardrail | undefined {
  const { id, name, clientId, severity, ruleType } = rule;
  if (
    !(
      id &&
      name &&
      (severity === "WARNING" || severity === "INFO" || severity === "BLOCK")
    )
  ) {
    return;
  }
  return {
    id,
    name,
    clientId,
    severity,
    ruleType,
    scope: clientId === null ? "organization" : "client",
  };
}

const pageChars = 12_000;
interface Ranked {
  blocking: boolean;
  constraint: Constraint;
  score: number;
}

function asConstraint(
  rule: PreloadedPolicyGuardrail,
  guardrail: AlertGuardrail,
  normalized: string
): Constraint {
  const parts = [`${rule.name}: ${rule.description}`];
  if (rule.pattern) {
    parts.push(`Match pattern ${rule.pattern}`);
  }
  if (rule.keywords?.length) {
    // Name, description and pattern are bounded by the settings API.
    // The optional keyword list is unbounded. Include only matching terms
    // when the complete list would crowd out the policy itself.
    const keywords = rule.keywords.join(", ");
    const matched =
      keywords.length > 4000
        ? rule.keywords
            .filter(
              (key) =>
                key.trim() && normalized.includes(key.toLowerCase().trim())
            )
            .join(", ")
            .slice(0, 4000)
        : keywords;
    if (matched) {
      parts.push(`Keywords ${matched}`);
    }
  }
  return {
    id: `preloaded-guardrail-${rule.id}`,
    guardrail,
    type: "policy",
    source: "preloaded",
    topicIds: [],
    value: parts.join("\n"),
    confidence: 0.95,
    severity: guardrail.severity,
  };
}

function pagesFor(ranked: Ranked[], limit: number) {
  const pages: Constraint[][] = [[]];
  let chars = 0;
  for (const { constraint, score, blocking } of ranked) {
    let page = pages.at(-1);
    if (!page || limit <= 0) {
      break;
    }
    if (page.length >= limit || chars + constraint.value.length > pageChars) {
      if (!(blocking || score)) {
        continue;
      }
      page = [];
      pages.push(page);
      chars = 0;
    }
    if (pages.length > 1 && !(blocking || score)) {
      continue;
    }
    page.push(constraint);
    chars += constraint.value.length;
  }
  const [rules = [], ...deferred] = pages;
  // Retain severity order after admission by relevance.
  rules.sort(
    (a, b) => Number(b.severity === "BLOCK") - Number(a.severity === "BLOCK")
  );
  return { rules, deferred, omitted: ranked.length - rules.length };
}

export function selectGuardrails(
  payload: PreloadedContextPayload | null,
  text: string,
  semanticMatches: string[],
  limit: number
) {
  const normalized = text.toLowerCase();
  const words = tokens(text);
  const ranked: Ranked[] = [];
  const seen = new Set<string>();
  for (const rule of payload?.activePolicyGuardrails ?? []) {
    if (
      rule.isActive === false ||
      (rule.clientId !== null && rule.clientId !== payload?.clientId) ||
      seen.has(rule.id)
    ) {
      continue;
    }
    const guardrail = metadata(rule);
    if (!guardrail) {
      continue;
    }
    seen.add(guardrail.id);
    const constraint = asConstraint(rule, guardrail, normalized);
    const critical = guardrail.severity === "BLOCK";
    const exact = matchesKeyword(rule, normalized);
    const score =
      (exact ? 1000 : 0) +
      (semanticMatches.includes(rule.id) ? 100 : 0) +
      overlap(words, tokens(constraint.value));
    ranked.push({ constraint, score, blocking: critical });
  }
  ranked.sort(
    (a, b) => b.score - a.score || Number(b.blocking) - Number(a.blocking)
  );
  return pagesFor(ranked, limit);
}

export const guardrailSeverity: Record<
  AlertGuardrail["severity"],
  AlertSeverity
> = {
  BLOCK: "critical",
  WARNING: "high",
  INFO: "low",
};

// The decision model establishes whether the rule applies. These narrow
// overrides keep a generic policy label from widening a private audience.
export function ruleCategory(
  constraint: Constraint,
  speaker: SpeakerIdentity,
  kind: AlertCategory
): AlertCategory {
  const rule = constraint.guardrail;
  if (!rule) {
    return kind;
  }
  const text = constraint.value;
  if (rule.ruleType === "NDA" || disclosure.test(text)) {
    return "information_risk";
  }
  if (tone.test(text)) {
    return "tone_warning";
  }
  if (promise.test(text) && speaker.type === "TEAM") {
    return "risky_commitment";
  }
  if (coercion.test(text) && speaker.type === "EXTERNAL") {
    return "pressure_detected";
  }
  return kind;
}

// Only attach uncited intrinsic risks to a unique matching rule. Similarity
// never creates a risk and a generic policy warning requires an explicit ref.
export function intrinsicRule(
  constraints: Constraint[],
  speaker: SpeakerIdentity,
  kind: AlertCategory,
  text: string
) {
  if (kind !== "risky_commitment" && kind !== "information_risk") {
    return;
  }
  const words = tokens(text);
  const supported = constraints.filter(
    (c) =>
      c.guardrail &&
      ruleCategory(c, speaker, "policy_violation") === kind &&
      overlap(words, tokens(c.value)) >= 2
  );
  if (supported.length === 1) {
    return supported[0];
  }
}
