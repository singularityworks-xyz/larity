import { z } from "zod";
import type { Tier4AlertKind } from "../types";
import { claimSpans } from "./claims";

const comparison = z
  .object({
    priorClause: z.number().int().nonnegative(),
    attribute: z.enum([
      "price",
      "entitlement",
      "scope",
      "deadline",
      "quantity",
      "ownership",
      "other",
      "unknown",
    ]),
    scope: z.enum(["same", "different", "unknown"]),
    period: z.enum(["overlap", "same_event", "disjoint", "unknown"]),
    conditions: z.enum(["same", "different", "unknown"]),
    priorStatus: z.enum([
      "settled",
      "proposal",
      "estimate",
      "report",
      "unknown",
    ]),
    currentStatus: z.enum([
      "assertion",
      "repudiation",
      "question",
      "proposal",
      "estimate",
      "amendment",
      "correction",
      "unknown",
    ]),
    relation: z.enum(["incompatible", "compatible", "unknown"]),
    quantity: z.enum(["none", "supported", "uncertain"]),
  })
  .strict();

export const comparisonField = comparison.nullable();
export type Comparison = z.infer<typeof comparison>;

// Only expose the subset used by both structured-output providers.
// Validation of the index and attribution remains local.
const properties = Object.fromEntries(
  Object.entries(comparison.shape).map(([name, field]) => [
    name,
    field instanceof z.ZodEnum
      ? { type: "string", enum: field.options }
      : { type: "integer" },
  ])
);
export const comparisonSchema = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      additionalProperties: false,
      properties,
      required: Object.keys(properties),
    },
  ],
};

export const comparisonInstructions = ` For self_contradiction, team_inconsistency and client_backtrack, supply comparison with priorClause indexing the cited history item's clauses. For self_contradiction only, ref 0 can cite a strictly earlier CURRENT clause when one verified speaker reverses a settled term within the same turn. Do not flag a repeated term, a self-correction, a negotiating alternative or a conditional exception. Before nominating, check whether both quoted statements can hold together when the adjacent context is included. A shared term can refer to distinct steps or deliverables. Check which obligation the speaker actually changed. For every other kind use comparison:null. Compare the same obligation, affected party, product, attribute, effective period and conditions. Read adjacent qualifiers. For deadlines cite the clause containing the actual deadline, including when the transcriber separates it from the promise. Use deadline for calendar dates, even when the same order count is repeated. Period compares the obligations, not speaking dates. Use same_event for one identifiable transaction, commitment or decision even without dates, overlap for overlapping effective windows, disjoint for separate windows, unknown if the connection is unclear. A common topic alone is insufficient. A definite promise under a condition is settled for that condition even if not yet triggered. Compare the consequences only under the same condition. Use entitlement for whether something is included, waived or owed without comparing amounts. For a nonnumeric entitlement, cite the complete statements of the obligation and its reversal. Distinguish when payment is collected from whether it is owed. When one term charges a fee and the other waives it, use entitlement with quantity none if the conflict is whether a fee applies. Use price for differences in monetary amounts. Distinguish standard vs negotiated terms, conditional alternatives, questions, offers and mutually agreed amendments from a refusal to honor settled terms. An explicit denial of a binding term is repudiation. Only nominate a reversal if the two statements cannot coexist. Use unknown for missing context. For quantity use none when no amount is needed, supported only for unambiguous comparable amounts with consistent units and scale, uncertain for shorthand or suspicious formatting. Never add a missing unit or scale.`;

export function comparesClaims(kind: Tier4AlertKind) {
  return (
    kind === "self_contradiction" ||
    kind === "client_backtrack" ||
    kind === "team_inconsistency"
  );
}

export function indexedClauses(text: string) {
  return claimSpans(text).map(({ index, text: part }) => ({
    index,
    text: part,
  }));
}

const possibleOutcome = /\b(?:could|might)\s+(?!(?:not|only)\b)\p{L}/iu;
const bindingLanguage =
  /\b(?:guarantee[ds]?|promise[ds]?|commit(?:s|ted)?|agreed|signed|entitled|must|shall|will)\b/iu;
const generalGuaranteeDisclaimer =
  /^(?:nothing (?:is|can be) guaranteed(?:\s+in\s+[^.!?;]+)?|there are no guarantees\s+in\s+[^.!?;]+)[.!]?$/iu;

export function compatibleClaimForce(prior: string, current: string) {
  return (
    // A broad statement about uncertainty does not address a specific outcome.
    generalGuaranteeDisclaimer.test(current.trim()) ||
    (possibleOutcome.test(prior) && !bindingLanguage.test(prior))
  );
}

export function assessComparison(proof: Comparison, history: string) {
  const prior = claimSpans(history)[proof.priorClause];
  if (
    !prior ||
    Object.values(proof).includes("unknown") ||
    proof.quantity === "uncertain"
  ) {
    return null;
  }
  if (
    proof.scope !== "same" ||
    proof.conditions !== "same" ||
    (proof.period !== "overlap" && proof.period !== "same_event") ||
    proof.priorStatus !== "settled" ||
    !["assertion", "repudiation"].includes(proof.currentStatus) ||
    proof.relation !== "incompatible"
  ) {
    return "compatible";
  }
  if (
    proof.quantity === "none" &&
    (proof.attribute === "price" || proof.attribute === "quantity")
  ) {
    return null;
  }
  return prior;
}
