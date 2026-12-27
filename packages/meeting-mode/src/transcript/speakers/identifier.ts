import { speakerLabel } from "@larity/contracts/speakers";
import { redis } from "@larity/db/redis";
import { createMeetingModeLogger } from "../../logger";
import type { SpeakerIdentity } from "../utterances/types";
import {
  createDisputedSpeaker,
  createUnidentifiedSpeaker,
} from "../utterances/types";
import { ClockOffsetTracker } from "./clock-offset";
import {
  DEFAULT_SPEAKER_CONFIG,
  type MappingSource,
  type SpeakerIdentifierConfig,
  type SpeakerMapping,
  type VadActivityInterval,
  type VadSignal,
  type VadSpeakerState,
} from "./types";

const log = createMeetingModeLogger("speaker-identifier");

const CLOCK_OFFSET_TTL_SECONDS = 2 * 60 * 60;

const MAX_VAD_INTERVAL_MS = 10_000;
const numberedSpeaker = /^spk_(0|[1-9]\d{0,2}|1\d{3})$/u;

interface ClockOffsetRedisClient {
  expire?(key: string, seconds: number): Promise<unknown>;
  hset(key: string, field: string, value: string): Promise<unknown>;
}

interface ClockOffsetLogger {
  error(obj: { err: unknown; sessionId: string }, msg: string): void;
}

async function persistClockOffset(
  redisClient: ClockOffsetRedisClient,
  sessionId: string,
  userId: string,
  medianOffset: number,
  logger: ClockOffsetLogger
): Promise<void> {
  try {
    await redisClient.hset(
      `meeting.clock_offsets.${sessionId}`,
      userId,
      medianOffset.toString()
    );
    if (typeof redisClient.expire === "function") {
      await redisClient.expire(
        `meeting.clock_offsets.${sessionId}`,
        CLOCK_OFFSET_TTL_SECONDS
      );
    }
  } catch (err) {
    logger.error({ err, sessionId }, "Failed to persist clock offset to Redis");
  }
}

function manualRole(index: number, type: "TEAM" | "EXTERNAL"): SpeakerMapping {
  return {
    diarizationIndex: index,
    speaker: { ...createUnidentifiedSpeaker(index), type, confidence: 1 },
    confirmedAt: Date.now(),
    confidence: 1,
    lastUtteranceTs: Date.now(),
  };
}

export class SpeakerIdentifier {
  private readonly sessionId: string;
  private readonly config: SpeakerIdentifierConfig;
  private readonly vadState: Map<string, VadSpeakerState> = new Map();
  private readonly vadIntervalsByUser: Map<string, VadActivityInterval[]> =
    new Map();

  private readonly indexToSpeakerId: Map<number, string> = new Map();
  private readonly speakerMappings: Map<string, SpeakerMapping> = new Map();
  private readonly provisionalIndexToUser: Map<
    number,
    { userId: string; updatedAt: number }
  > = new Map();

  private readonly confirmations = new Map<
    number,
    { userId: string; count: number; lastTs: number }
  >();
  private joinedHostId?: string;
  private readonly userIdToSpeakerId: Map<string, string> = new Map();
  private readonly teamMembers: Map<
    string,
    { userId: string; name: string; role?: "host" | "participant" }
  > = new Map();

  private readonly clockTracker = new ClockOffsetTracker();
  private readonly vadHistory: Array<{
    userId: string;
    type: "vad_speaking" | "vad_silence";
    clientSendTs: number;
    serverReceiveTs: number;
    adjustedTs: number;
    role?: "host" | "participant";
  }> = [];

  constructor(sessionId: string, config?: Partial<SpeakerIdentifierConfig>) {
    this.sessionId = sessionId;
    this.config = { ...DEFAULT_SPEAKER_CONFIG, ...config };
  }

  registerTeamMember(
    userId: string,
    name: string,
    role?: "host" | "participant"
  ): void {
    const existing = this.teamMembers.get(userId);
    if (role === "host") {
      this.joinedHostId = userId;
    } else if (role === "participant" && this.joinedHostId === userId) {
      this.joinedHostId = undefined;
    }
    this.teamMembers.set(userId, {
      userId,
      name,
      role: role ?? existing?.role,
    });

    this.provisionalIndexToUser.clear();
    const mapping = this.speakerMappings.get(this.teamSpeakerId(userId));
    if (mapping && name.trim() && name !== userId) {
      mapping.speaker = { ...mapping.speaker, name };
    }
  }

  // Restored speaker IDs can be sparse. Never give a newly joined user a
  // slot already held by a different teammate or a manually confirmed role.
  private teamSpeakerId(userId: string) {
    const existing = this.userIdToSpeakerId.get(userId);
    if (existing) {
      const mapping = this.speakerMappings.get(existing);
      if (!mapping || mapping.speaker.userId === userId) {
        return existing;
      }
    }
    const reserved = new Set(this.userIdToSpeakerId.values());
    let slot = reserved.size;
    while (
      this.speakerMappings.has(`spk_${slot}`) ||
      reserved.has(`spk_${slot}`)
    ) {
      slot++;
    }
    const id = `spk_${slot}`;
    this.userIdToSpeakerId.set(userId, id);
    return id;
  }

  changeParticipantRole(
    speakerId: string,
    role: "TEAM" | "EXTERNAL"
  ): SpeakerMapping[] {
    const change = this.prepareRoleChange(speakerId, role);
    change.apply();
    return change.mappings;
  }

  // Keep the proposed mappings detached from live identity state until
  // the authoritative host write commits.
  prepareRoleChange(speakerId: string, role: "TEAM" | "EXTERNAL") {
    const mappings = this.roleMappings(speakerId, role);
    return {
      mappings,
      apply: () => {
        if (mappings.some((m) => m.speaker.speakerId !== speakerId)) {
          this.speakerMappings.delete(speakerId);
          // VAD can attach another slot while the host write is pending.
          // Release those links too, but assign only the committed slots.
          for (const [index, owner] of this.indexToSpeakerId) {
            if (owner === speakerId) {
              this.indexToSpeakerId.delete(index);
              this.provisionalIndexToUser.delete(index);
              this.confirmations.delete(index);
            }
          }
        }
        for (const mapping of mappings) {
          const id = mapping.speaker.speakerId;
          this.speakerMappings.set(id, mapping);
          for (const index of mapping.speaker.diarizationIndices) {
            this.provisionalIndexToUser.delete(index);
            this.confirmations.delete(index);
            this.indexToSpeakerId.set(index, id);
          }
        }
      },
    };
  }

  private roleMappings(
    speakerId: string,
    role: "TEAM" | "EXTERNAL"
  ): SpeakerMapping[] {
    const mapping = this.speakerMappings.get(speakerId);
    if (!mapping) {
      const index = Number(numberedSpeaker.exec(speakerId)?.[1]);
      if (
        !Number.isInteger(index) ||
        index < 1000 ||
        index >= 1999 ||
        this.indexToSpeakerId.has(index)
      ) {
        return [];
      }
      return [manualRole(index, role)];
    }
    if (
      mapping.speaker.isHost ||
      mapping.speaker.isCurrentUser ||
      mapping.diarizationIndex < 1000
    ) {
      return [];
    }
    // A repeated role is not a new contact confirmation. A name withheld
    // after conflicting speech must stay hidden on the roster.
    if (role === "EXTERNAL" && mapping.clientMemberId) {
      return [];
    }
    if (role === "EXTERNAL" && mapping.speaker.userId) {
      // A teammate can span several voice numbers. Removing the account
      // must not turn them into one shared, confirmable client identity.
      // Restored records can each contain just one of the assigned indices.
      const indices = [...this.indexToSpeakerId]
        .filter(([, assigned]) => assigned === speakerId)
        .map(([index]) => index);
      if (indices.some((index) => index < 1000 || index >= 1999)) {
        return [];
      }
      return indices.map((index) => manualRole(index, role));
    }
    const unlink = mapping.clientMemberId && role === "TEAM";
    return [
      {
        ...mapping,
        clientMemberId: unlink ? undefined : mapping.clientMemberId,
        confidence: 1,
        speaker: {
          ...mapping.speaker,
          name: unlink
            ? speakerLabel(mapping.diarizationIndex)
            : mapping.speaker.name,
          type: role,
          confidence: 1,
        },
      },
    ];
  }

  getSpeakerMappingBySpeakerId(speakerId: string): SpeakerMapping | undefined {
    return this.speakerMappings.get(speakerId);
  }

  hydrate(mappings: Map<number, SpeakerMapping>): void {
    this.provisionalIndexToUser.clear();
    for (const [index, mapping] of mappings) {
      if (index === 999 || index === 1999) {
        continue;
      }
      const speakerId = mapping.speaker.speakerId;
      this.indexToSpeakerId.set(index, speakerId);
      this.speakerMappings.set(speakerId, mapping);

      if (mapping.speaker.type === "TEAM" && mapping.speaker.userId) {
        const isHost =
          mapping.speaker.isHost ||
          mapping.speaker.isCurrentUser ||
          (mapping.speaker.diarizationIndices?.some((idx) => idx < 1000) ??
            false);

        mapping.speaker.isHost = isHost;
        mapping.speaker.isCurrentUser = isHost;

        this.teamMembers.set(mapping.speaker.userId, {
          userId: mapping.speaker.userId,
          name: mapping.speaker.name,
          role: isHost ? "host" : "participant",
        });
        this.userIdToSpeakerId.set(mapping.speaker.userId, speakerId);
      }
    }
    log.info(
      { sessionId: this.sessionId, count: mappings.size },
      "Hydrated existing speaker mappings from persistence"
    );
  }

  processVadSignal(signal: VadSignal): void {
    const { userId, type, clientSendTs, serverReceiveTs, role } = signal;

    let teamMember = this.teamMembers.get(userId);
    if (!teamMember) {
      this.registerTeamMember(userId, userId, role);
      teamMember = this.teamMembers.get(userId);
      log.info(
        { sessionId: this.sessionId, userId, role },
        "Auto-registered team member from VAD signal"
      );
    }

    if (!teamMember) {
      return;
    }

    this.clockTracker.addSample(userId, clientSendTs, serverReceiveTs);
    const medianOffset = this.clockTracker.getMedianOffset(userId);
    const adjustedTs = clientSendTs + medianOffset;

    this.vadHistory.push({
      userId,
      type,
      clientSendTs,
      serverReceiveTs,
      adjustedTs,
      role,
    });

    if (redis && typeof redis.hset === "function") {
      persistClockOffset(redis, this.sessionId, userId, medianOffset, log);
    }

    if (type === "vad_speaking") {
      this.vadState.set(userId, { isSpeaking: true, startTs: adjustedTs });
      this.openInterval(userId, adjustedTs);
    } else {
      this.vadState.set(userId, { isSpeaking: false, startTs: adjustedTs });
      this.closeInterval(userId, adjustedTs);
    }
    this.provisionalIndexToUser.clear();
  }

  processSttPartial(diarizationIndex: number, eventTimestamp: number): void {
    if (
      this.indexToSpeakerId.has(diarizationIndex) ||
      this.clockTracker.isUntrusted()
    ) {
      return;
    }

    this.pruneProvisional(eventTimestamp);
    const correlatedUserId = this.activeCandidate(
      diarizationIndex,
      eventTimestamp
    );
    if (!correlatedUserId) {
      return;
    }

    this.provisionalIndexToUser.set(diarizationIndex, {
      userId: correlatedUserId,
      updatedAt: eventTimestamp,
    });
  }

  identifySpeakerForFinal(
    diarizationIndex: number,
    utteranceTimestamp: number
  ): SpeakerIdentity {
    if (diarizationIndex === 999) {
      // Only the current host can send microphone frames. Missing diarization
      // says nothing about the person, so never persist the fallback as a voice.
      const host = this.joinedHostId && this.teamMembers.get(this.joinedHostId);
      return host
        ? this.createTeamIdentity(
            this.teamSpeakerId(host.userId),
            host.userId,
            host.name,
            999
          )
        : createUnidentifiedSpeaker(999);
    }
    if (diarizationIndex === 1999) {
      return createUnidentifiedSpeaker(1999);
    }
    const mapping = this.getSpeakerMapping(diarizationIndex);
    if (
      mapping &&
      (mapping.speaker.type === "TEAM" || mapping.speaker.confidence > 0)
    ) {
      if (
        this.conflictsWithTeamVoice(
          mapping.speaker,
          diarizationIndex,
          utteranceTimestamp
        )
      ) {
        return createDisputedSpeaker(diarizationIndex);
      }
      mapping.lastUtteranceTs = utteranceTimestamp;
      return voiceForTurn(mapping.speaker, diarizationIndex);
    }
    if (diarizationIndex < 1000) {
      const host = Array.from(this.teamMembers.values()).find(
        (m) => m.role === "host"
      );
      if (host) {
        return this.resolveIdentity(
          host.userId,
          diarizationIndex,
          utteranceTimestamp,
          "final_confirmed",
          1
        );
      }
    }
    if (this.clockTracker.isUntrusted()) {
      return createUnidentifiedSpeaker(diarizationIndex);
    }
    this.pruneProvisional(utteranceTimestamp);
    const userId = this.confirmedUser(diarizationIndex, utteranceTimestamp);
    return userId
      ? this.resolveIdentity(
          userId,
          diarizationIndex,
          utteranceTimestamp,
          "final_confirmed",
          1
        )
      : createUnidentifiedSpeaker(diarizationIndex);
  }

  identifySpeaker(
    diarizationIndex: number,
    utteranceTimestamp: number
  ): SpeakerIdentity {
    return this.identifySpeakerForFinal(diarizationIndex, utteranceTimestamp);
  }

  // A diarization number can be reused. Only directly overlapping remote
  // activity challenges a known teammate. Never transfer their private route.
  private conflictsWithTeamVoice(
    speaker: SpeakerIdentity,
    index: number,
    at: number
  ) {
    if (
      index < 1000 ||
      speaker.type !== "TEAM" ||
      !speaker.userId ||
      this.clockTracker.isUntrusted()
    ) {
      return false;
    }
    return this.getActiveMembersAt(at, 0).some(
      (userId) =>
        userId !== speaker.userId &&
        this.teamMembers.get(userId)?.role === "participant"
    );
  }

  private activeCandidate(index: number, timestamp: number) {
    if (index === 999 || index === 1999) {
      return;
    }
    const candidates = this.getActiveMembersAt(timestamp).filter((userId) => {
      const member = this.teamMembers.get(userId);
      return member && isChannelRoleMatch(index, member.role);
    });
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  // Partial results only cache a candidate for the same start time. Any new
  // voice activity invalidates it. A final counts at most once, even when
  // replayed by the late identification path.
  private confirmedUser(index: number, timestamp: number) {
    const candidate = this.provisionalIndexToUser.get(index);
    const userId =
      candidate?.updatedAt === timestamp
        ? candidate.userId
        : this.activeCandidate(index, timestamp);
    if (!userId || this.config.minConfirmationSignals <= 1) {
      return userId;
    }
    const prior = this.confirmations.get(index);
    if (prior && prior.lastTs >= timestamp) {
      return;
    }
    const count = prior?.userId === userId ? prior.count + 1 : 1;
    this.confirmations.set(index, { userId, count, lastTs: timestamp });
    return count >= this.config.minConfirmationSignals ? userId : undefined;
  }

  private resolveLateIdentity(
    correlatedUserId: string,
    diarizationIndex: number,
    timestamp: number
  ): SpeakerIdentity {
    return this.resolveIdentity(
      correlatedUserId,
      diarizationIndex,
      timestamp,
      "retroactive_vad",
      0.9
    );
  }

  tryLateIdentification(
    pendingUtterances: Array<{ diarizationIndex: number; timestamp: number }>
  ): Array<{ diarizationIndex: number; speaker: SpeakerIdentity }> {
    const results: Array<{
      diarizationIndex: number;
      speaker: SpeakerIdentity;
    }> = [];

    if (this.clockTracker.isUntrusted()) {
      return results;
    }

    for (const pending of pendingUtterances) {
      const existingSpeakerId = this.indexToSpeakerId.get(
        pending.diarizationIndex
      );
      if (existingSpeakerId) {
        const mapping = this.speakerMappings.get(existingSpeakerId);
        if (
          mapping &&
          (mapping.speaker.type === "TEAM" || mapping.speaker.confidence > 0)
        ) {
          continue;
        }
      }

      const correlatedUserId = this.confirmedUser(
        pending.diarizationIndex,
        pending.timestamp
      );

      if (correlatedUserId) {
        const speaker = this.resolveLateIdentity(
          correlatedUserId,
          pending.diarizationIndex,
          pending.timestamp
        );

        if (speaker.type !== "EXTERNAL") {
          results.push({ diarizationIndex: pending.diarizationIndex, speaker });
          log.info(
            {
              diarizationIndex: pending.diarizationIndex,
              userId: correlatedUserId,
            },
            "Retroactive speaker identification"
          );
        }
      }
    }

    return results;
  }

  getSpeakerMapping(diarizationIndex: number): SpeakerMapping | undefined {
    const speakerId = this.indexToSpeakerId.get(diarizationIndex);
    if (!speakerId) {
      return;
    }
    return this.speakerMappings.get(speakerId);
  }

  getAllMappings(): Map<number, SpeakerMapping> {
    const result = new Map<number, SpeakerMapping>();
    for (const [index, speakerId] of this.indexToSpeakerId) {
      const mapping = this.speakerMappings.get(speakerId);
      if (mapping) {
        result.set(index, mapping);
      }
    }
    return result;
  }

  getVadState(): Map<string, VadSpeakerState> {
    return new Map(this.vadState);
  }

  isSpeaking(userId: string): boolean {
    return this.vadState.get(userId)?.isSpeaking ?? false;
  }

  getSessionId(): string {
    return this.sessionId;
  }

  getTeamMemberCount(): number {
    return this.teamMembers.size;
  }

  getIdentifiedCount(): number {
    return this.indexToSpeakerId.size;
  }

  getStats(): {
    teamMembers: number;
    identifiedSpeakers: number;
    activeVadSignals: number;
  } {
    let activeVad = 0;
    for (const state of this.vadState.values()) {
      if (state.isSpeaking) {
        activeVad++;
      }
    }

    return {
      teamMembers: this.teamMembers.size,
      identifiedSpeakers: this.indexToSpeakerId.size,
      activeVadSignals: activeVad,
    };
  }

  exportSessionState(): {
    vadHistory: Array<{
      userId: string;
      type: "vad_speaking" | "vad_silence";
      clientSendTs: number;
      serverReceiveTs: number;
      adjustedTs: number;
      role?: "host" | "participant";
    }>;
    speakerMappings: Record<string, SpeakerMapping>;
    teamMembers: Array<{
      userId: string;
      name: string;
      role?: "host" | "participant";
    }>;
  } {
    const mappings: Record<string, SpeakerMapping> = {};
    for (const [index, speakerId] of this.indexToSpeakerId) {
      const mapping = this.speakerMappings.get(speakerId);
      if (mapping) {
        mappings[index.toString()] = mapping;
      }
    }

    const members = Array.from(this.teamMembers.values());

    return {
      vadHistory: [...this.vadHistory],
      speakerMappings: mappings,
      teamMembers: members,
    };
  }

  reset(): void {
    this.vadState.clear();
    this.vadIntervalsByUser.clear();
    this.indexToSpeakerId.clear();
    this.speakerMappings.clear();
    this.provisionalIndexToUser.clear();
    this.confirmations.clear();
    this.vadHistory.length = 0;
    log.info({ sessionId: this.sessionId }, "Speaker identifier reset");
  }

  private createTeamIdentity(
    speakerId: string,
    userId: string,
    name: string,
    diarizationIndex: number
  ): SpeakerIdentity {
    const isHost = this.teamMembers.get(userId)?.role === "host";
    const isCurrentUser = isHost;

    return {
      speakerId,
      type: "TEAM",
      userId,
      name,
      diarizationIndices: [diarizationIndex],
      isCurrentUser,
      confidence: 1,
      isHost,
    };
  }

  private getActiveMembersAt(
    timestamp: number,
    windowMs = this.config.correlationWindowMs
  ): string[] {
    const speakingMembers: string[] = [];
    const lower = timestamp - windowMs;
    const upper = timestamp + windowMs;

    for (const [userId, intervals] of this.vadIntervalsByUser) {
      for (let i = intervals.length - 1; i >= 0; i -= 1) {
        const interval = intervals[i];
        if (!interval) {
          continue;
        }
        const isClosed = interval.endTs !== undefined;
        const endTs = interval.endTs ?? interval.startTs + MAX_VAD_INTERVAL_MS;
        const effectiveLower = isClosed
          ? timestamp - Math.min(windowMs, this.config.vadTrailingCooldownMs)
          : lower;

        const overlaps = interval.startTs <= upper && endTs >= effectiveLower;
        if (overlaps) {
          speakingMembers.push(userId);
          break;
        }
        if (endTs < lower) {
          break;
        }
      }
    }
    return speakingMembers;
  }

  private resolveIdentity(
    correlatedUserId: string,
    diarizationIndex: number,
    utteranceTimestamp: number,
    source: MappingSource,
    confidence: number
  ): SpeakerIdentity {
    const teamMember = this.teamMembers.get(correlatedUserId);
    if (!teamMember) {
      return createUnidentifiedSpeaker(diarizationIndex);
    }
    const targetSpeakerId = this.teamSpeakerId(correlatedUserId);

    const existingMapping = this.speakerMappings.get(targetSpeakerId);
    if (existingMapping) {
      const isSameChannelClass =
        existingMapping.speaker.diarizationIndices.every(
          (idx) => idx >= 1000 === diarizationIndex >= 1000
        );
      if (isSameChannelClass) {
        if (
          !existingMapping.speaker.diarizationIndices.includes(diarizationIndex)
        ) {
          existingMapping.speaker = {
            ...existingMapping.speaker,
            diarizationIndices: [
              ...existingMapping.speaker.diarizationIndices,
              diarizationIndex,
            ],
          };
        }
        existingMapping.lastUtteranceTs = Math.max(
          existingMapping.lastUtteranceTs,
          utteranceTimestamp
        );
        existingMapping.source = source;
        existingMapping.confidence = Math.max(
          existingMapping.confidence,
          confidence
        );
        this.indexToSpeakerId.set(diarizationIndex, targetSpeakerId);
        this.provisionalIndexToUser.delete(diarizationIndex);
        return voiceForTurn(existingMapping.speaker, diarizationIndex);
      }

      log.warn(
        {
          diarizationIndex,
          correlatedUserId,
          existingIndicesCount:
            existingMapping.speaker.diarizationIndices.length,
        },
        "Channel class mismatch: refusing to merge diarization index into existing user mapping"
      );
      return createUnidentifiedSpeaker(diarizationIndex);
    }

    const speaker = this.createTeamIdentity(
      targetSpeakerId,
      correlatedUserId,
      teamMember.name,
      diarizationIndex
    );
    const mapping: SpeakerMapping = {
      diarizationIndex,
      speaker,
      confirmedAt: Date.now(),
      confidence,
      lastUtteranceTs: utteranceTimestamp,
      source,
    };
    this.indexToSpeakerId.set(diarizationIndex, speaker.speakerId);
    this.speakerMappings.set(speaker.speakerId, mapping);
    this.provisionalIndexToUser.delete(diarizationIndex);

    log.info(
      {
        diarizationIndex,
        userId: correlatedUserId,
        name: teamMember.name,
        source,
      },
      "Speaker identified as team member"
    );
    return speaker;
  }

  private openInterval(userId: string, adjustedTs: number): void {
    const intervals = this.vadIntervalsByUser.get(userId) ?? [];
    const latest = intervals.at(-1);
    if (latest && latest.endTs === undefined) {
      if (adjustedTs > latest.startTs + MAX_VAD_INTERVAL_MS) {
        latest.endTs = latest.startTs + MAX_VAD_INTERVAL_MS;
        intervals.push({ userId, startTs: adjustedTs });
      } else {
        latest.startTs = Math.min(latest.startTs, adjustedTs);
      }
    } else {
      intervals.push({ userId, startTs: adjustedTs });
    }
    this.trimIntervals(intervals);
    this.vadIntervalsByUser.set(userId, intervals);
  }

  private closeInterval(userId: string, adjustedTs: number): void {
    const intervals = this.vadIntervalsByUser.get(userId);
    const latest = intervals?.at(-1);
    if (!latest || latest.endTs !== undefined) {
      return;
    }
    if (adjustedTs <= latest.startTs) {
      intervals?.pop();
      return;
    }
    latest.endTs = adjustedTs;
  }

  private trimIntervals(intervals: VadActivityInterval[]): void {
    const overflow = intervals.length - this.config.maxVadIntervalsPerUser;
    if (overflow > 0) {
      intervals.splice(0, overflow);
    }
  }

  private pruneProvisional(now: number): void {
    const minTs = now - this.config.provisionalTtlMs;
    for (const [idx, entry] of this.provisionalIndexToUser) {
      if (entry.updatedAt < minTs) {
        this.provisionalIndexToUser.delete(idx);
      }
    }
  }
}

// The mapping is an aggregate. A final belongs to just one observed voice.
function voiceForTurn(speaker: SpeakerIdentity, index: number) {
  return speaker.diarizationIndices.length === 1
    ? speaker
    : { ...speaker, diarizationIndices: [index] };
}

/**
 * Hardened role-to-channel isolation:
 * - System Audio (indices 1000+) MUST NOT correlate to the Host (Mic).
 * - Mic Audio (indices 0-999) MUST NOT correlate to a Participant (System).
 */
function isChannelRoleMatch(
  diarizationIndex: number,
  role?: "host" | "participant"
): boolean {
  const isSystemChannel = diarizationIndex >= 1000;
  const effectiveRole = role || (isSystemChannel ? "participant" : "host");

  if (effectiveRole === "host") {
    // Host must NOT be on a system channel
    return !isSystemChannel;
  }
  return isSystemChannel;
}
