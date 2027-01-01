import { prisma } from "@larity/db/client";
import type { PreloadedContextPayload } from "../../../constraint/types";
import { createMeetingModeLogger } from "../../../logger";
import { miniLMThresholds } from "../../../topic/minilm";
import { cosineSimilarity } from "../../../topic/similarity";
import type { Utterance } from "../../../transcript/utterances/types";
import { selectGuardrails } from "../../live/guardrails";
import { incrementCounter } from "../../metrics";
import type { Tier3Result } from "../../types";

const log = createMeetingModeLogger("tier3-search");

export interface CommitmentLedgerSearchAdapter {
  search(
    sessionId: string,
    embedding: number[],
    options?: { k?: number; minSimilarity?: number }
  ): Array<
    | { commitment: { id: string }; similarity: number }
    | { id: string; score: number }
  >;
}

export type OrganizationMemoryQuery = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Tier3Result["memoryMatches"]>;

type MemoryProbe = (clientId: string) => Promise<{ available: boolean }[]>;

// Preloads are bounded by date and row count. Check the full client scope
// instead of assuming empty preloads imply empty searchable history.
const probeMemory: MemoryProbe = (clientId) => prisma.$queryRaw<
  { available: boolean }[]
>`
  SELECT EXISTS (SELECT 1 FROM decisions
   WHERE "clientId"=${clientId} AND status='ACTIVE' AND embedding IS NOT NULL)
   OR EXISTS (SELECT 1 FROM important_points
   WHERE "clientId"=${clientId} AND embedding IS NOT NULL)
   AS available
`;

export class Tier3SearchEngine {
  private readonly MEMORY_THRESHOLD = 0.7;
  private readonly minilm: boolean;
  private readonly ledgerThreshold: number;

  private readonly queryMemory: OrganizationMemoryQuery;

  private readonly probeMemory: MemoryProbe;

  constructor(
    options: {
      minilm?: boolean;
      queryMemory?: OrganizationMemoryQuery;
      probeMemory?: MemoryProbe;
    } = {}
  ) {
    this.minilm = options.minilm ?? false;
    this.ledgerThreshold = this.minilm ? miniLMThresholds.commitment : 0.8;
    this.probeMemory = options.probeMemory ?? probeMemory;
    this.queryMemory =
      options.queryMemory ??
      ((strings, ...values) =>
        prisma.$queryRaw<Tier3Result["memoryMatches"]>(strings, ...values));
  }

  async canSkipMemory(payload: PreloadedContextPayload | null, text = "") {
    if (!payload) {
      return true;
    }
    if (
      payload.openDecisions.length ||
      payload.knownConstraints.length ||
      payload.priorCommitments.length ||
      payload.activePolicyGuardrails.length > 24 ||
      selectGuardrails(payload, text, [], 24).omitted
    ) {
      return false;
    }
    try {
      const rows = await this.probeMemory(payload.clientId);
      return rows.length === 1 && rows[0]?.available === false;
    } catch {
      incrementCounter("pipeline.memory_probe_errors_total");
      return false;
    }
  }

  async evaluate(
    utterance: Utterance,
    payload: PreloadedContextPayload | null,
    commitmentManager: CommitmentLedgerSearchAdapter,
    recentEmbeddings: number[][],
    signal?: AbortSignal
  ): Promise<Tier3Result> {
    const { embedding, sessionId } = utterance;

    if (!embedding || embedding.length === 0) {
      log.warn(
        { utteranceId: utterance.utteranceId },
        "No embedding provided to Tier 3, skipping checks"
      );
      return {
        forceTier4: false,
        noveltyScore: 0,
        memoryMatches: [],
        memoryStatus: "unavailable",
        ledgerMatches: [],
      };
    }

    if (!payload) {
      const ledgerProbe = commitmentManager.search(sessionId, embedding, {
        k: 1,
        minSimilarity: this.ledgerThreshold,
      });
      if (ledgerProbe.length === 0) {
        const noveltyScore = await this.checkNovelty(
          embedding,
          recentEmbeddings
        );
        return {
          forceTier4: false,
          noveltyScore,
          memoryMatches: [],
          memoryStatus: "not_configured",
          ledgerMatches: [],
        };
      }
    }

    const tasks = [
      this.checkNovelty(embedding, recentEmbeddings),
      this.searchCommitmentLedger(sessionId, embedding, commitmentManager),
      this.boundedMemory(embedding, payload, signal),
    ] as const;

    const [noveltyScore, ledgerMatches, memory] = await Promise.all(tasks);

    const forceTier4 = memory.matches.length > 0 || ledgerMatches.length > 0;

    return {
      forceTier4,
      noveltyScore,
      memoryMatches: memory.matches,
      memoryStatus: memory.status,
      ledgerMatches,
    };
  }

  private checkNovelty(
    embedding: number[],
    recentEmbeddings: number[][]
  ): Promise<number> {
    let maxSim = 0;
    for (const recent of recentEmbeddings) {
      if (recent && recent.length > 0) {
        const sim = cosineSimilarity(embedding, recent);
        if (sim > maxSim) {
          maxSim = sim;
        }
      }
    }
    return Promise.resolve(maxSim);
  }

  private searchCommitmentLedger(
    sessionId: string,
    embedding: number[],
    commitmentManager: CommitmentLedgerSearchAdapter
  ): Promise<Array<{ id: string; score: number }>> {
    try {
      const matches = commitmentManager.search(sessionId, embedding, {
        k: 3,
        minSimilarity: this.ledgerThreshold,
      });
      if (this.minilm) {
        incrementCounter("pipeline.minilm_ledger_queries_total");
        if (matches.length) {
          incrementCounter("pipeline.minilm_ledger_hits_total");
        }
      }
      return Promise.resolve(
        matches.map((m) => normalizeLedgerSearchRow(m)).filter((row) => row.id)
      );
    } catch (error) {
      log.error(
        { err: error, sessionId },
        "Failed to search commitment ledger in Tier 3"
      );
      return Promise.resolve([]);
    }
  }

  private async boundedMemory(
    embedding: number[],
    payload: PreloadedContextPayload | null,
    signal?: AbortSignal
  ) {
    if (!(signal && payload)) {
      return this.searchMemory(embedding, payload);
    }
    const unavailable = { matches: [], status: "unavailable" as const };
    if (signal.aborted) {
      return unavailable;
    }
    const { promise, resolve } = Promise.withResolvers<typeof unavailable>();
    const abort = () => {
      incrementCounter("pipeline.memory_deadline_total");
      resolve(unavailable);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await Promise.race([
        this.searchMemory(embedding, payload),
        promise,
      ]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  private async searchMemory(
    embedding: number[],
    payload: PreloadedContextPayload | null
  ): Promise<{
    matches: Tier3Result["memoryMatches"];
    status: NonNullable<Tier3Result["memoryStatus"]>;
  }> {
    if (!payload) {
      return { matches: [], status: "not_configured" };
    }

    // The archive is still in Gemini's vector space. Never compare the
    // two models or claim historical coverage when a client has memory.
    if (this.minilm) {
      return {
        matches: [],
        status: (await this.canSkipMemory(payload)) ? "ok" : "unavailable",
      };
    }
    const { clientId, orgId } = payload;
    const asOf = new Date(payload.loadedAt);
    const vectorStr = `[${embedding.join(",")}]`;
    try {
      // Retrieve evidence text with its rank. Startup preloads are bounded and
      // cannot hydrate every row a vector search may find later in a meeting.
      // One round trip also avoids borrowing three pool connections per utterance.
      const matches = await this.queryMemory`
        SELECT * FROM (
          (SELECT 'decision' AS type, id, title || ': ' || content AS item,
            1 - (embedding <=> ${vectorStr}::vector) AS score,
            "createdAt"::text AS "meetingDate", status::text AS status
           FROM decisions
           WHERE "clientId" = ${clientId} AND "createdAt" <= ${asOf} AND status = 'ACTIVE' AND embedding IS NOT NULL
           ORDER BY embedding <=> ${vectorStr}::vector LIMIT 2)
          UNION ALL
          (SELECT 'policy_guardrail' AS type, id, name || ': ' || description AS item,
            1 - (embedding <=> ${vectorStr}::vector) AS score,
            "createdAt"::text AS "meetingDate", 'active' AS status
           FROM policy_guardrails
           WHERE "orgId" = ${orgId} AND "isActive" = true AND "updatedAt" <= ${asOf}
             AND ("clientId" IS NULL OR "clientId" = ${clientId}) AND embedding IS NOT NULL
           ORDER BY embedding <=> ${vectorStr}::vector LIMIT 2)
          UNION ALL
          (SELECT 'important_point' AS type, id, content AS item,
            1 - (embedding <=> ${vectorStr}::vector) AS score,
            "createdAt"::text AS "meetingDate", category::text AS status
           FROM important_points
           WHERE ("commitmentStatus" IS NULL OR "commitmentStatus" NOT IN ('contradicted','superseded')) AND "clientId" = ${clientId} AND "createdAt" <= ${asOf} AND embedding IS NOT NULL
           ORDER BY embedding <=> ${vectorStr}::vector LIMIT 2)
        ) AS evidence
        WHERE score >= ${this.MEMORY_THRESHOLD}
        ORDER BY score DESC;
      `;
      return { matches, status: "ok" };
    } catch (error) {
      log.error(
        { err: error, clientId },
        "Failed to execute pgvector search in Tier 3"
      );
      incrementCounter("pipeline.retrieval_errors_total");
      return { matches: [], status: "unavailable" };
    }
  }
}

function normalizeLedgerSearchRow(m: unknown): {
  id: string;
  score: number;
} {
  if (typeof m !== "object" || m === null) {
    return { id: "", score: 0 };
  }

  const row = m as {
    commitment?: { id?: string };
    similarity?: number;
    id?: string;
    score?: number;
  };

  const id = row.commitment?.id ?? row.id ?? "";

  let score = 0;
  if (typeof row.similarity === "number") {
    score = row.similarity;
  } else if (typeof row.score === "number") {
    score = row.score;
  }

  return { id, score };
}
