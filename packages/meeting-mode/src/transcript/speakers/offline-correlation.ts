import { spokenNameEvidence } from "@larity/contracts/speakers";
import { createMeetingModeLogger } from "../../logger";
import { isEcho } from "../echo";
import type { Utterance } from "../utterances/types";
import { ContactNames } from "./contact-names";
import type {
  SessionSpeakerStatePayload,
  SessionStateSpeakerMapping,
  SessionStateTeamMember,
} from "./types";

const log = createMeetingModeLogger("offline-correlation");

const NON_WORD_REGEX = /[^\p{L}\p{M}\p{N}\s]/gu;
const WHITESPACE_SPLIT_REGEX = /\s+/;
const DIGIT_REGEX = /\d+/;

const RECONCILIATION_WINDOW_SECONDS = 3.0;
const TIMESTAMP_MS_THRESHOLD = 1_000_000_000_000;

const MAX_UNCLOSED_VAD_INTERVAL_MS = 10_000;

const MIN_VAD_INTERVAL_DURATION_MS = 1000;

export interface VadInterval {
  endTs: number;
  role?: "host" | "participant";
  startTs: number;
  userId: string;
}

export interface BatchUtteranceSegment {
  channel: number;
  clientMemberId?: string;
  duration: number;
  id: string;
  speaker: string;
  speakerType?: "TEAM" | "EXTERNAL";
  text: string;
  timestamp: number;
  unresolvedSpeaker?: boolean;
}

export function reconstructVadIntervals(
  vadHistory: Array<{
    userId: string;
    type: "vad_speaking" | "vad_silence";
    adjustedTs: number;
    role?: "host" | "participant";
  }>
): VadInterval[] {
  const intervals: VadInterval[] = [];
  const activeIntervals = new Map<
    string,
    { startTs: number; role?: "host" | "participant" }
  >();

  const sortedHistory = [...vadHistory].sort(
    (a, b) => a.adjustedTs - b.adjustedTs
  );

  for (const signal of sortedHistory) {
    const { userId, type, adjustedTs, role } = signal;
    if (type === "vad_speaking") {
      if (!activeIntervals.has(userId)) {
        activeIntervals.set(userId, { startTs: adjustedTs, role });
      }
    } else if (type === "vad_silence") {
      const active = activeIntervals.get(userId);
      if (active) {
        intervals.push({
          userId,
          startTs: active.startTs,
          endTs: adjustedTs,
          role: active.role ?? role,
        });
        activeIntervals.delete(userId);
      }
    }
  }

  if (sortedHistory.length > 0) {
    const firstTs = sortedHistory[0]?.adjustedTs ?? 0;
    const lastTs = sortedHistory.at(-1)?.adjustedTs ?? firstTs;

    for (const [userId, active] of activeIntervals.entries()) {
      const naturalEnd = Math.max(
        active.startTs + MIN_VAD_INTERVAL_DURATION_MS,
        lastTs
      );

      const cappedEnd = Math.min(
        active.startTs + MAX_UNCLOSED_VAD_INTERVAL_MS,
        naturalEnd
      );

      intervals.push({
        userId,
        startTs: active.startTs,
        endTs: cappedEnd,
        role: active.role,
      });
    }
  }

  return intervals;
}

export function isChannelRoleMatchOffline(
  channel: number,
  role?: "host" | "participant"
): boolean {
  if (!role) {
    return true;
  }
  if (channel === 0) {
    return role === "host";
  }
  if (channel === 1) {
    return role === "participant";
  }
  return true;
}

function getOverlapDuration(
  a: number,
  b: number,
  x: number,
  y: number
): number {
  const start = Math.max(a, x);
  const end = Math.min(b, y);
  return Math.max(0, end - start);
}

export function calculateTextMetrics(
  str1: string,
  str2: string
): { jaccard: number; containment: number } {
  const tokenize = (s: string): string[] =>
    s
      .normalize("NFC")
      .toLowerCase()
      .replace(NON_WORD_REGEX, "")
      .trim()
      .split(WHITESPACE_SPLIT_REGEX)
      .filter(Boolean);

  const getBigrams = (words: string[]): string[] => {
    const bigrams: string[] = [];
    for (let i = 0; i < words.length - 1; i++) {
      bigrams.push(`${words[i]}_${words[i + 1]}`);
    }
    if (bigrams.length === 0) {
      return words;
    }
    return bigrams;
  };

  const w1 = tokenize(str1);
  const w2 = tokenize(str2);

  if (w1.length === 0 && w2.length === 0) {
    return { jaccard: 1.0, containment: 1.0 };
  }
  if (w1.length === 0 || w2.length === 0) {
    return { jaccard: 0.0, containment: 0.0 };
  }

  const b1 = new Set(getBigrams(w1));
  const b2 = new Set(getBigrams(w2));

  let intersectionSize = 0;
  for (const bigram of b1) {
    if (b2.has(bigram)) {
      intersectionSize++;
    }
  }

  const unionSize = b1.size + b2.size - intersectionSize;
  if (unionSize === 0) {
    return { jaccard: 0.0, containment: 0.0 };
  }

  const jaccard = intersectionSize / unionSize;
  const containment = b1.size === 0 ? 0 : intersectionSize / b1.size;

  return { jaccard, containment };
}

export function calculateTextSimilarity(str1: string, str2: string): number {
  return calculateTextMetrics(str1, str2).jaccard;
}

export function translateBatchSpeakerName(
  speakerLabel: string,
  channel: number,
  clientName?: string
): { name: string; type: "TEAM" | "EXTERNAL" } {
  const match = speakerLabel.match(DIGIT_REGEX);
  if (!match) {
    return { name: speakerLabel, type: channel === 0 ? "TEAM" : "EXTERNAL" };
  }

  const idxNum = Number.parseInt(match[0], 10);

  if (clientName && channel === 1) {
    return { name: `${clientName} - ${idxNum + 1}`, type: "EXTERNAL" };
  }

  const charCode = 65 + (idxNum % 26);
  return {
    name: `Speaker ${String.fromCharCode(charCode)}`,
    type: channel === 0 ? "TEAM" : "EXTERNAL",
  };
}

function correlateVAD(
  segment: BatchUtteranceSegment,
  segmentStartMs: number,
  segmentEndMs: number,
  segmentDurationMs: number,
  vadIntervals: VadInterval[],
  teamMemberMap: Map<string, SessionStateTeamMember>,
  userToNameMap: Map<string, string>
): { name: string | null; isAmbiguous: boolean; userId: string | null } {
  const candidates: Array<{ userId: string; overlap: number }> = [];

  for (const interval of vadIntervals) {
    const role = interval.role ?? teamMemberMap.get(interval.userId)?.role;
    if (!isChannelRoleMatchOffline(segment.channel, role)) {
      continue;
    }

    const overlap = getOverlapDuration(
      segmentStartMs,
      segmentEndMs,
      interval.startTs,
      interval.endTs
    );
    if (overlap > 0) {
      const existing = candidates.find((c) => c.userId === interval.userId);
      if (existing) {
        existing.overlap += overlap;
      } else {
        candidates.push({ userId: interval.userId, overlap });
      }
    }
  }

  const passingCandidates = candidates.filter(
    (c) => c.overlap >= 0.6 * segmentDurationMs
  );

  if (passingCandidates.length === 1) {
    // biome-ignore lint/style/noNonNullAssertion: guaranteed by length === 1 check
    const userId = passingCandidates[0]!.userId;
    const name = userToNameMap.get(userId) || userId;
    return { name, isAmbiguous: false, userId };
  }

  if (passingCandidates.length > 1) {
    return { name: null, isAmbiguous: true, userId: null };
  }

  return { name: null, isAmbiguous: false, userId: null };
}

function textualFallback(
  segment: BatchUtteranceSegment,
  liveUtterances: Utterance[],
  connectionStartTimeSec: number
): Utterance | null {
  const candidates = liveUtterances.filter((lu) => {
    if (lu.channel !== undefined && lu.channel !== segment.channel) {
      return false;
    }
    const luTimeSec =
      lu.timestamp > TIMESTAMP_MS_THRESHOLD
        ? lu.timestamp / 1000
        : lu.timestamp;
    const luRelativeSec = lu.startOffset ?? luTimeSec - connectionStartTimeSec;
    return (
      Math.abs(segment.timestamp - luRelativeSec) <=
      RECONCILIATION_WINDOW_SECONDS
    );
  });

  let bestMatch: Utterance | null = null;
  let bestSim = 0.0;

  for (const lu of candidates) {
    const sim = calculateTextSimilarity(segment.text, lu.text);
    if (sim > bestSim) {
      bestSim = sim;
      bestMatch = lu;
    }
  }

  const threshold = segment.channel === 1 ? 0.3 : 0.7;
  if (bestMatch && bestSim >= threshold) {
    return bestMatch;
  }

  return null;
}

function checkVadCorrelation(
  segment: BatchUtteranceSegment,
  segmentStartMs: number,
  segmentEndMs: number,
  segmentDurationMs: number,
  vadIntervals: VadInterval[],
  teamMemberMap: Map<string, SessionStateTeamMember>,
  userToNameMap: Map<string, string>,
  liveUtterances: Utterance[],
  connectionStartTimeSec: number
): {
  name: string | null;
  type: "TEAM" | "EXTERNAL" | null;
  isAmbiguous: boolean;
} {
  const vadResult = correlateVAD(
    segment,
    segmentStartMs,
    segmentEndMs,
    segmentDurationMs,
    vadIntervals,
    teamMemberMap,
    userToNameMap
  );

  if (vadResult.name) {
    let correlatedSpeakerType: "TEAM" | "EXTERNAL" = "TEAM";
    let isAmbiguous = false;

    const matchedLiveUtt = liveUtterances.find((lu) => {
      if (lu.channel !== undefined && lu.channel !== segment.channel) {
        return false;
      }
      const luTimeSec =
        lu.timestamp > TIMESTAMP_MS_THRESHOLD
          ? lu.timestamp / 1000
          : lu.timestamp;
      const luRelativeSec =
        lu.startOffset ?? luTimeSec - connectionStartTimeSec;
      return (
        Math.abs(segment.timestamp - luRelativeSec) <=
        RECONCILIATION_WINDOW_SECONDS
      );
    });

    if (matchedLiveUtt?.speaker?.type === "EXTERNAL") {
      isAmbiguous = true;
      correlatedSpeakerType = "EXTERNAL";
    }

    return { name: vadResult.name, type: correlatedSpeakerType, isAmbiguous };
  }

  return { name: null, type: null, isAmbiguous: vadResult.isAmbiguous };
}

// The batch recognizer restarts its speaker numbering for every chunk.
// A confirmed contact can only carry across by time on the same audio track.
// Count each instant once even when the live provider returned overlapping turns.
function alignedContact(
  segment: BatchUtteranceSegment,
  turns: Utterance[],
  mappings: Record<string, SessionStateSpeakerMapping>
): SessionStateSpeakerMapping | undefined {
  if (segment.channel !== 1 || !(segment.duration > 0)) {
    return;
  }
  const end = segment.timestamp + segment.duration;
  let covered = 0;
  let last = segment.timestamp;
  let match: SessionStateSpeakerMapping | undefined;
  for (const turn of turns) {
    if (turn.startOffset >= end) {
      break;
    }
    const stop = Math.min(end, turn.startOffset + turn.duration);
    if (turn.channel !== 1 || stop <= segment.timestamp || turn.duration <= 0) {
      continue;
    }
    const { speaker } = turn;
    const index = speaker.diarizationIndices?.[0];
    const current = index === undefined ? undefined : mappings[index];
    if (
      !current?.clientMemberId ||
      speaker.type !== "EXTERNAL" ||
      speaker.userId ||
      speaker.nameDisputed ||
      spokenNameEvidence(turn.text, current.speaker.name) === "different" ||
      spokenNameEvidence(segment.text, current.speaker.name) === "different" ||
      speaker.diarizationIndices.length !== 1 ||
      speaker.speakerId !== current.speaker.speakerId ||
      (match && current.clientMemberId !== match.clientMemberId)
    ) {
      return;
    }
    match = current;
    covered += Math.max(0, stop - Math.max(last, turn.startOffset));
    last = Math.max(stop, last);
  }
  return covered >= 0.75 * segment.duration ? match : undefined;
}

function correlateSingleSegment(
  segment: BatchUtteranceSegment,
  vadIntervals: VadInterval[],
  teamMemberMap: Map<string, SessionStateTeamMember>,
  userToNameMap: Map<string, string>,
  liveUtterances: Utterance[],
  connectionStartTime: number,
  connectionStartTimeSec: number,
  effectiveHostName: string,
  speakerMappings: Record<string, SessionStateSpeakerMapping>,
  clientName?: string
): { name: string; type: "TEAM" | "EXTERNAL"; clientMemberId?: string } {
  if (segment.channel === 1 && segment.unresolvedSpeaker) {
    return { name: "Unknown speaker", type: "EXTERNAL" };
  }
  const contact = alignedContact(segment, liveUtterances, speakerMappings);
  if (contact) {
    return {
      name: contact.speaker.name,
      type: "EXTERNAL",
      clientMemberId: contact.clientMemberId,
    };
  }

  const segmentStartMs = connectionStartTime + segment.timestamp * 1000;
  const segmentEndMs = segmentStartMs + segment.duration * 1000;
  const segmentDurationMs = segment.duration * 1000;

  let correlatedSpeakerName: string | null = null;
  let correlatedSpeakerType: "TEAM" | "EXTERNAL" | null = null;
  let isAmbiguous = false;

  if (segmentDurationMs > 0) {
    const vadCheck = checkVadCorrelation(
      segment,
      segmentStartMs,
      segmentEndMs,
      segmentDurationMs,
      vadIntervals,
      teamMemberMap,
      userToNameMap,
      liveUtterances,
      connectionStartTimeSec
    );
    correlatedSpeakerName = vadCheck.isAmbiguous ? null : vadCheck.name;
    correlatedSpeakerType = vadCheck.type;
    isAmbiguous = vadCheck.isAmbiguous;
  }

  if (!correlatedSpeakerName || isAmbiguous) {
    const fallbackMatch = textualFallback(
      segment,
      liveUtterances,
      connectionStartTimeSec
    );
    if (
      fallbackMatch?.speaker.type === "TEAM" &&
      fallbackMatch.speaker.userId &&
      teamMemberMap.has(fallbackMatch.speaker.userId)
    ) {
      correlatedSpeakerName = fallbackMatch.speaker.name;
      correlatedSpeakerType = fallbackMatch.speaker.type;
    }
  }

  if (!correlatedSpeakerName) {
    if (segment.channel === 0) {
      correlatedSpeakerName = effectiveHostName;
      correlatedSpeakerType = "TEAM";
    } else {
      const translated = translateBatchSpeakerName(
        segment.speaker,
        segment.channel,
        clientName
      );
      correlatedSpeakerName = translated.name;
      correlatedSpeakerType = translated.type;
    }
  }

  const finalType =
    correlatedSpeakerType ?? (segment.channel === 0 ? "TEAM" : "EXTERNAL");
  return { name: correlatedSpeakerName, type: finalType };
}

// Rebuild dispute windows for older transcripts and for speech outside the
// live ring buffer. Keep the original speaker metadata for team correlation.
function eligibleContacts(
  turns: Utterance[],
  mappings: Record<string, SessionStateSpeakerMapping>
) {
  const byContact = new Map<SessionStateSpeakerMapping, Utterance[]>();
  for (const turn of turns) {
    const [index] = turn.speaker.diarizationIndices ?? [];
    const contact = index === undefined ? undefined : mappings[index];
    if (
      turn.channel !== 1 ||
      !contact?.clientMemberId ||
      turn.speaker.speakerId !== contact.speaker.speakerId
    ) {
      continue;
    }
    const history = byContact.get(contact) ?? [];
    history.push(turn);
    byContact.set(contact, history);
  }
  const blocked = new Set<Utterance>();
  const names = new ContactNames();
  for (const [contact, history] of byContact) {
    const first = history[0];
    if (!first) {
      continue;
    }
    for (const { turn, speaker } of names.reidentify(
      first.sessionId,
      history,
      contact.speaker
    )) {
      if (speaker.nameDisputed) {
        blocked.add(turn);
      }
    }
  }
  return turns.map((turn) =>
    blocked.has(turn)
      ? { ...turn, speaker: { ...turn.speaker, nameDisputed: true } }
      : turn
  );
}

export function processOfflineCorrelation(options: {
  batchSegments: BatchUtteranceSegment[];
  sessionState: SessionSpeakerStatePayload;
  liveUtterances: Utterance[];
  connectionStartTime: number;
  hostName: string;
  clientName?: string;
}): BatchUtteranceSegment[] {
  const {
    batchSegments,
    sessionState,
    connectionStartTime,
    hostName,
    clientName,
  } = options;
  const liveUtterances = [...options.liveUtterances].sort(
    (a, b) => a.startOffset - b.startOffset
  );

  const eligible = eligibleContacts(
    liveUtterances,
    sessionState.speakerMappings
  );

  log.info(
    {
      segmentCount: batchSegments.length,
      vadSignals: sessionState.vadHistory.length,
      liveCount: liveUtterances.length,
    },
    "Starting offline speaker correlation"
  );

  const vadIntervals = reconstructVadIntervals(sessionState.vadHistory);
  const teamMemberMap = new Map<string, SessionStateTeamMember>(
    sessionState.teamMembers.map((m: SessionStateTeamMember) => [m.userId, m])
  );

  const userToNameMap = new Map<string, string>();
  for (const member of sessionState.teamMembers) {
    userToNameMap.set(member.userId, member.name);
  }

  const connectionStartTimeSec = connectionStartTime / 1000;

  const hostMembers = sessionState.teamMembers.filter(
    (m: SessionStateTeamMember) => m.role === "host"
  );
  if (hostMembers.length > 1) {
    log.warn(
      { hostCount: hostMembers.length },
      "Multiple host-role team members in session state; using first for channel-0 fallback"
    );
  }
  const effectiveHostName = hostMembers[0]?.name ?? hostName;

  const nonEchoSegments = batchSegments.filter((seg0) => {
    if (seg0.channel !== 0) {
      return true;
    }

    if (
      batchSegments.some((other) => other.channel === 1 && isEcho(seg0, other))
    ) {
      log.info(
        { id: seg0.id, timestamp: seg0.timestamp },
        "Discarding client-to-mic echo segment in offline correlation"
      );
      return false;
    }
    return true;
  });

  const resultSegments: BatchUtteranceSegment[] = [];

  for (const segment of nonEchoSegments) {
    const correlated = correlateSingleSegment(
      segment,
      vadIntervals,
      teamMemberMap,
      userToNameMap,
      eligible,
      connectionStartTime,
      connectionStartTimeSec,
      effectiveHostName,
      sessionState.speakerMappings,
      clientName
    );

    resultSegments.push({
      ...segment,
      speaker: correlated.name,
      speakerType: correlated.type,
      clientMemberId: correlated.clientMemberId,
    });
  }

  return resultSegments;
}
