import { createDualChannelSession } from "./deepgram/streaming/dual-channel-session";
import { MAX_CONNECTIONS } from "./env";
import { createSttLogger } from "./logger";

const log = createSttLogger("session-manager");

interface SessionConnection {
  close(): void | Promise<void>;
  preconnect?(): void;
  reserveRemoteSpeakers?(count: number): void;
  sendAudio(
    audioBuffer: Buffer,
    sequence?: number,
    capturedAtMs?: number
  ): void;
  setAudioStreamStart(serverAudioStartTs: number): void;
}

type ConnectionFactory = (sessionId: string) => SessionConnection;

export class SessionManager {
  private readonly relayed = new Map<string, [number, number]>();
  private readonly connections: Map<string, SessionConnection> = new Map();
  private readonly createConnection: ConnectionFactory;

  constructor(createConnection?: ConnectionFactory) {
    this.createConnection =
      createConnection ??
      ((sessionId: string) => createDualChannelSession(sessionId));
  }

  createSession(sessionId: string): boolean {
    if (this.connections.has(sessionId)) {
      log.info(`Session ${sessionId} already exists`);
      return true;
    }

    if (this.connections.size >= MAX_CONNECTIONS) {
      log.error(
        `Max connections (${MAX_CONNECTIONS}) reached, rejecting ${sessionId}`
      );
      return false;
    }

    const connection = this.createConnection(sessionId);
    this.connections.set(sessionId, connection);

    log.info(
      `Session ${sessionId} ready (${this.connections.size}/${MAX_CONNECTIONS})`
    );

    return true;
  }

  reserveRemoteSpeakers(sessionId: string, count: number) {
    const connection = this.connections.get(sessionId);
    if (!connection?.reserveRemoteSpeakers) {
      throw new Error("Cannot reserve remote speakers");
    }
    connection.reserveRemoteSpeakers(count);
  }

  connectSession(sessionId: string): void {
    const connection = this.connections.get(sessionId);
    if (!connection) {
      return;
    }
    try {
      connection.preconnect?.();
    } catch (error) {
      log.error(
        error as Error,
        `Eager connect failed for ${sessionId} — lazy connect remains`
      );
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const connection = this.connections.get(sessionId);
    if (!connection) {
      log.info(`Session ${sessionId} not found for close`);
      return;
    }

    this.connections.delete(sessionId);
    this.relayed.delete(sessionId);
    await connection.close();

    log.info(
      `Closed session ${sessionId} (${this.connections.size}/${MAX_CONNECTIONS})`
    );
  }

  sendAudio(
    sessionId: string,
    audioBuffer: Buffer,
    sequence?: number,
    capturedAtMs?: number
  ): void {
    const connection = this.connections.get(sessionId);
    if (!connection) {
      return;
    }

    const channel = audioBuffer[0];
    if (sequence !== undefined && (channel === 0 || channel === 1)) {
      const next = this.relayed.get(sessionId) ?? [0, 0];
      if (sequence < next[channel]) {
        return;
      }
      connection.sendAudio(audioBuffer, sequence, capturedAtMs);
      next[channel] = sequence + 1;
      this.relayed.set(sessionId, next);
      return;
    }
    connection.sendAudio(audioBuffer);
  }

  setAudioStreamStart(sessionId: string, serverAudioStartTs: number): void {
    const connection = this.connections.get(sessionId);
    if (connection) {
      connection.setAudioStreamStart(serverAudioStartTs);
    }
  }

  hasSession(sessionId: string): boolean {
    return this.connections.has(sessionId);
  }

  get sessionCount(): number {
    return this.connections.size;
  }

  async closeAll(): Promise<void> {
    log.info(`Closing all ${this.connections.size} sessions...`);

    const sessionIds = Array.from(this.connections.keys());
    await Promise.all(sessionIds.map((id) => this.closeSession(id)));

    log.info("All sessions closed");
  }
}

export const sessionManager = new SessionManager();
