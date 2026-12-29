import { z } from "zod";
import type { Tier4AlertKind } from "../types";
import { claimSpans } from "./claims";

const comparison = z
  .object({
    priorClause: z.number().int().nonnegative(),
    attribute: z.enum([
      "price",
      "scope",
      "deadline",
      "quantity",
      "ownership",
      "other",
      "unknown",
    ]),
    scope: z.enum(["same", "different", "unknown"]),
    period: z.enum(["overlap", "disjoint", "unknown"]),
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
type Comparison = z.infer<typeof comparison>;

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

export const comparisonInstructions = ` For self_contradiction, team_inconsistency and client_backtrack, supply comparison with priorClause indexing the cited history item's clauses. For every other kind use comparison:null. Compare the same obligation, affected party, product, attribute, effective period and conditions. Read adjacent qualifiers. Distinguish standard vs negotiated terms, conditional alternatives, questions, offers and mutually agreed amendments from a refusal to honor settled terms. An explicit denial of a binding term is repudiation. Only nominate a reversal if the two statements cannot coexist. Use unknown for missing context. For quantity use none when no amount is needed, supported only for unambiguous comparable amounts with consistent units and scale, uncertain for shorthand or suspicious formatting. Never add a missing unit or scale.`;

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
    proof.period !== "overlap" ||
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
