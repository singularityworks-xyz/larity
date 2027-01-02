import type { Constraint } from "../../constraint/types";
import { tokenize } from "../text-utils";
import type { Tier4Context } from "../types";
import type { ClaimSpan } from "./claims";
import { intrinsicRule, ruleCategory, ruleText } from "./guardrails";

const permissionOrDenial =
  /\b(?:(?:do|did|will|have|is|are|was|were) not|(?:ca|could|do|did|wo|would|have|is|are|was|were)n['’]t|never|with (?:permission|approval|consent)|(?:permitted|approved) to)\b/iu;
const credentialLabel =
  /^(?:api_key|aws_access_key|ssh_private_key|jwt|password_assignment):(.+)$/su;
const disclosedCredential =
  /\b(?:i|we) (?:just |already |have )?(?:shared|disclosed|revealed|sent|posted|published) (?:an? |the |our |my )?(?:passwords?|api keys?|access tokens?|private keys?|credentials?)\b/iu;
const namedSecret =
  /\b(?:the|our|my) (?:password|secret|api key|access token|private key) (?:is|was) (?!to\b|how\b|knowing\b)[\p{L}\p{N}]/iu;
const observedDisclosure =
  /\b(?:shared|disclosed|revealed|sent|posted|published)\b|\b(?:is|was|are|were|stands at|currently at|launches?|ships?)\s+(?:at\s+|on\s+)?[$€£₹\d]/iu;
const explicitRestrictedScope =
  /\b(?:external|outsiders?|third[- ]part(?:y|ies)|public|customers?|clients?|prospects?|vendors?|contractors?|unauthorized|unverified|without (?:clearance|approval|consent))\b/iu;
const audienceMention =
  /\b(?:to|with|in front of) (?:an? |the |our )?(?:client|customer|vendor|contractor|prospect|public|outsider|external)\b/iu;
const genericRuleWords = new Set(
  "about any are call client company confidential content customer data disclose disclosure discussion external figures information internal meeting never only policy private prohibit public restricted sensitive share should statement talking unauthorized unverified warning without".split(
    " "
  )
);

const trailingPlural = /s$/u;

function policySubjectWords(text: string) {
  return new Set(
    tokenize(text)
      .map((word) => word.replace(trailingPlural, ""))
      .filter((word) => word.length >= 4 && !genericRuleWords.has(word))
  );
}

function hasExactCredential(context: Tier4Context, text: string) {
  return context.tier1Result.detections.some((detection) => {
    const credential =
      detection.type === "technical_pattern"
        ? credentialLabel.exec(detection.value)?.[1]
        : undefined;
    return !!credential && text.includes(credential);
  });
}

function matchesRestrictedScope(
  context: Tier4Context,
  clause: string,
  instruction: string
) {
  if (!explicitRestrictedScope.test(instruction)) {
    return true;
  }
  return (
    audienceMention.test(clause) ||
    context.recentUtterances.some(
      ({ speaker }) => speaker.type === "EXTERNAL" && speaker.confidence > 0
    )
  );
}

function matchesRuleEvidence(
  context: Tier4Context,
  clause: string,
  rule: Constraint
) {
  if (
    !rule.guardrail ||
    ruleCategory(rule, context.speaker, "policy_violation") !==
      "information_risk"
  ) {
    return false;
  }
  const instruction = ruleText(rule);
  if (!matchesRestrictedScope(context, clause, instruction)) {
    return false;
  }
  if (intrinsicRule([rule], context.speaker, "information_risk", clause)) {
    return true;
  }
  if (!observedDisclosure.test(clause)) {
    return false;
  }
  const subject = policySubjectWords(instruction);
  const overlap = [...policySubjectWords(clause)].filter((w) => subject.has(w));
  return overlap.length >= 2;
}

export function supportsDisclosure(
  context: Tier4Context,
  span: ClaimSpan,
  rule?: Constraint
) {
  const { text } = span;
  // Inspect the cited clause. A verified credential elsewhere in this turn
  // cannot establish that an unrelated price or project detail was disclosed.
  if (hasExactCredential(context, text)) {
    return true;
  }
  if (text.endsWith("?") || permissionOrDenial.test(text)) {
    return false;
  }
  return (
    disclosedCredential.test(text) ||
    namedSecret.test(text) ||
    (!!rule && matchesRuleEvidence(context, text, rule))
  );
}
