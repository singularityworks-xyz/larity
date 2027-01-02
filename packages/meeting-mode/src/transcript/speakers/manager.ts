import { createMeetingModeLogger } from "../../logger";
import { SpeakerIdentifier } from "./identifier";
import type { VadSignal } from "./types";

const log = createMeetingModeLogger("speaker-manager");

const CLOCK_OFFSET_TTL_SECONDS = 2 * 60 * 60;

interface ClockOffsetStore {
  expire(key: string, seconds: number): Promise<unknown>;
  hset(key: string, field: string, value: string): Promise<unknown>;
}

export class SpeakerManager {
  private readonly identifiers: Map<string, SpeakerIdentifier> = new Map();

  private readonly clockOffsets: ClockOffsetStore;

  constructor(clockOffsets: ClockOffsetStore) {
    this.clockOffsets = clockOffsets;
  }

  getIdentifierIfExists(sessionId: string): SpeakerIdentifier | undefined {
    return this.identifiers.get(sessionId);
  }

  getIdentifier(sessionId: string): SpeakerIdentifier {
    let identifier = this.identifiers.get(sessionId);
    if (!identifier) {
      identifier = new SpeakerIdentifier(sessionId);
      this.identifiers.set(sessionId, identifier);
      log.info({ sessionId }, "Created new SpeakerIdentifier");
    }
    return identifier;
  }

  handleVadSignal(signal: VadSignal): void {
    const identifier = this.getIdentifier(signal.sessionId);
    const offset = identifier.processVadSignal(signal);
    if (offset !== undefined) {
      this.persistClockOffset(signal.sessionId, signal.userId, offset);
    }
  }

  private async persistClockOffset(
    sessionId: string,
    userId: string,
    offset: number
  ): Promise<void> {
    const key = `meeting.clock_offsets.${sessionId}`;
    try {
      await this.clockOffsets.hset(key, userId, String(offset));
      await this.clockOffsets.expire(key, CLOCK_OFFSET_TTL_SECONDS);
    } catch (err) {
      log.error({ err, sessionId }, "Failed to persist clock offset to Redis");
    }
  }

  registerTeamMember(
    sessionId: string,
    userId: string,
    name: string,
    role?: "host" | "participant"
  ): void {
    const identifier = this.getIdentifier(sessionId);
    identifier.registerTeamMember(userId, name, role);
    log.info(
      { sessionId, userId, name },
      "Registered team member in SpeakerIdentifier"
    );
  }

  removeSession(sessionId: string): void {
    if (this.identifiers.has(sessionId)) {
      this.identifiers.delete(sessionId);
      log.info({ sessionId }, "Removed SpeakerIdentifier");
    }
  }

  getAllIdentifiers(): Map<string, SpeakerIdentifier> {
    return new Map(this.identifiers);
  }
}
