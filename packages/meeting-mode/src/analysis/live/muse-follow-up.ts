import { z } from "zod";
import { batchSchemaFor, MAX_LIVE_RISKS } from "./risk-batch";

// Keep citation and confidence checks in readBatch. A required answer prevents
// an empty list of high-severity risks from silently skipping the medium check.
const states = ["open", "resolved", "uncertain"] as const;
const gap = z
  .object({
    state: z.enum(states),
    claim: z.number().int().nonnegative(),
    ref: z.number().int().nonnegative(),
    confidence: z.number().min(0).max(1),
  })
  .strict();
const envelope = z
  .object({ risks: z.array(z.unknown()), gap: z.unknown().optional() })
  .strict();

export const gapInstructions =
  " Always answer gap separately from risks. Copy followUp.claim and followUp.ref exactly. Ref 0 means CURRENT explicitly postpones discussion of an issue. A positive ref means CURRENT hands off after the cited work. Verify this against the speech. Set state open only for a real unresolved follow-up without either an owner or a date. The handoff recipient does not own the work by default. Use resolved for assigned, scheduled or completed work, uncertain for hypothetical, unclear or unsupported work. Give confidence in this assessment from 0 to 1. Never repeat the gap in risks.";

export function followUpSchema() {
  const batch = batchSchemaFor(false);
  return {
    ...batch,
    properties: {
      gap: {
        type: "object",
        additionalProperties: false,
        properties: {
          state: { type: "string", enum: [...states] },
          claim: { type: "integer" },
          ref: { type: "integer" },
          confidence: { type: "number" },
        },
        required: ["state", "claim", "ref", "confidence"],
      },
      ...batch.properties,
    },
    required: ["gap", "risks"],
  };
}

export function normalizeFollowUp(text: string | null) {
  if (!text) {
    return text;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return text;
  }
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) {
    return text;
  }
  const check = gap.safeParse(parsed.data.gap);
  const risks = parsed.data.risks.map((r) =>
    typeof r === "object" && r && "kind" in r && r.kind === "missing_clarity"
      ? null
      : r
  );
  if (!check.success) {
    risks.push(null);
  } else if (check.data.state === "open" && risks.length < MAX_LIVE_RISKS) {
    const { claim, ref, confidence } = check.data;
    risks.push({
      kind: "missing_clarity",
      severity: "medium",
      claim,
      ref,
      confidence,
    });
  }
  return JSON.stringify({ risks });
}
