import type { Redis } from "ioredis";
import { LEDGER_SNAPSHOT_DEBOUNCE_MS } from "../env";
import { createMeetingModeLogger } from "../logger";
import { CommitmentLedger, type CommitmentLedgerOptions } from "./ledger";
import type {
  ClaimRevision,
  Commitment,
  CommitmentCrossSpeakerSearchOptions,
  CommitmentInsertInput,
  CommitmentMatch,
  CommitmentSearchOptions,
  CommitmentStatusUpdate,
  LedgerHydrationResult,
} from "./types";

const log = createMeetingModeLogger("commitment-manager");

export class CommitmentManager {
  private readonly redis: Redis;
  private readonly ledgers = new Map<string, CommitmentLedger>();
  private readonly ledgerOptions: CommitmentLedgerOptions;
  private readonly snapshotDebounceMs: number;

  constructor(redis: Redis, options: CommitmentLedgerOptions = {}) {
    this.redis = redis;
    this.ledgerOptions = options;
    this.snapshotDebounceMs =
      options.snapshotDebounceMs ?? LEDGER_SNAPSHOT_DEBOUNCE_MS;
  }

  getLedger(sessionId: string): CommitmentLedger {
    let ledger = this.ledgers.get(sessionId);

    if (!ledger) {
      ledger = new CommitmentLedger(this.redis, sessionId, {
        ...this.ledgerOptions,
        snapshotDebounceMs: this.snapshotDebounceMs,
      });
      this.ledgers.set(sessionId, ledger);
    }

    return ledger;
  }

  async hydrateSession(sessionId: string): Promise<LedgerHydrationResult> {
    const ledger = this.getLedger(sessionId);
    const hydration = await ledger.hydrateFromSnapshot();

    log.info(
      {
        sessionId,
        loaded: hydration.loaded,
        skipped: hydration.skipped,
      },
      "Commitment ledger session hydrated"
    );

    return hydration;
  }

  addCommitment(
    sessionId: string,
    input: CommitmentInsertInput
  ): Promise<Commitment> {
    const ledger = this.getLedger(sessionId);
    return ledger.insert(input);
  }

  search(
    sessionId: string,
    embedding: number[],
    options: CommitmentSearchOptions = {}
  ): CommitmentMatch[] {
    const ledger = this.getLedger(sessionId);
    return ledger.search(embedding, options);
  }

  searchCrossSpeaker(
    sessionId: string,
    embedding: number[],
    options: CommitmentCrossSpeakerSearchOptions
  ): CommitmentMatch[] {
    const ledger = this.getLedger(sessionId);
    return ledger.searchCrossSpeaker(embedding, options);
  }

  getRevisions(sessionId: string) {
    return this.ledgers.get(sessionId)?.getRevisions() ?? [];
  }

  reviseUtterance(sessionId: string, revision: ClaimRevision) {
    return this.getLedger(sessionId).reviseUtterance(revision);
  }

  updateStatus(
    sessionId: string,
    commitmentId: string,
    update: CommitmentStatusUpdate
  ): Promise<Commitment | undefined> {
    const ledger = this.getLedger(sessionId);
    return ledger.updateStatus(commitmentId, update);
  }

  getAll(sessionId: string): Commitment[] {
    const ledger = this.ledgers.get(sessionId);
    if (!ledger) {
      return [];
    }
    return ledger.getAll();
  }

  release(sessionId: string) {
    this.ledgers.get(sessionId)?.closeInMemory();
    this.ledgers.delete(sessionId);
  }

  closeSession(sessionId: string): void {
    const ledger = this.ledgers.get(sessionId);
    if (!ledger) {
      return;
    }

    ledger
      .flushPendingSnapshot()
      .catch((error) => {
        log.error(
          { err: error, sessionId },
          "Commitment ledger snapshot flush failed on session close"
        );
      })
      .finally(() => {
        ledger.closeInMemory();
        this.ledgers.delete(sessionId);
      });
  }

  async closeSessionAwaitSnapshots(sessionId: string): Promise<void> {
    const ledger = this.ledgers.get(sessionId);
    if (!ledger) {
      return;
    }

    try {
      await ledger.flushPendingSnapshot();
    } catch (err) {
      log.error(
        { err, sessionId },
        "Commitment ledger snapshot flush failed on await-close"
      );
    } finally {
      ledger.closeInMemory();
      this.ledgers.delete(sessionId);
    }
  }

  async endSessionAndDeleteSnapshot(sessionId: string): Promise<Commitment[]> {
    const ledger = this.ledgers.get(sessionId);
    if (!ledger) {
      return [];
    }

    const drained = await ledger.closeAndDeleteSnapshot();
    this.ledgers.delete(sessionId);
    return drained;
  }

  async closeAll(): Promise<void> {
    const sessionIds = [...this.ledgers.keys()];
    await Promise.all(
      sessionIds.map((sessionId) => this.closeSessionAwaitSnapshots(sessionId))
    );
  }

  getLedgerCount(): number {
    return this.ledgers.size;
  }
}
