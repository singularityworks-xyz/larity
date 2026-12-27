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

function activeParticipants(
  startMs: number,
  durationMs: number,
  vadIntervals: VadInterval[],
  members: Map<string, SessionStateTeamMember>
): string[] {
  const coverage = new Map<string, number>();
  for (const interval of vadIntervals) {
    const { userId } = interval;
    if (
      members.get(userId)?.role !== "participant" ||
      interval.role === "host"
    ) {
      continue;
    }
    const overlap = getOverlapDuration(
      startMs,
      startMs + durationMs,
      interval.startTs,
      interval.endTs
    );
    if (overlap > 0) {
      coverage.set(userId, (coverage.get(userId) ?? 0) + overlap);
    }
  }
  return [...coverage]
    .filter(([, overlap]) => overlap >= 0.6 * durationMs)
    .map(([userId]) => userId);
}

// The batch recognizer restarts numbering with each chunk. Use canonical
// audio offsets and count each instant once, even for overlapping live turns.
function alignedTurns(
  segment: BatchUtteranceSegment,
  live: Utterance[]
): { turns: Utterance[]; substantial: boolean } {
  const turns: Utterance[] = [];
  const end = segment.timestamp + segment.duration;
  let covered = 0;
  let last = segment.timestamp;
  for (const turn of live) {
    if (turn.startOffset >= end) {
      break;
    }
    const stop = Math.min(end, turn.startOffset + turn.duration);
    if (
      turn.channel !== segment.channel ||
      stop <= segment.timestamp ||
      turn.duration <= 0
    ) {
      continue;
    }
    turns.push(turn);
    covered += Math.max(0, stop - Math.max(last, turn.startOffset));
    last = Math.max(stop, last);
  }
  return { turns, substantial: covered >= 0.75 * segment.duration };
}

function alignedParticipant(
  segment: BatchUtteranceSegment,
  live: ReturnType<typeof alignedTurns>,
  active: string[],
  members: Map<string, SessionStateTeamMember>,
  mappings: Record<string, SessionStateSpeakerMapping>
): string | undefined {
  if (active.length > 1) {
    return;
  }
  let userId = active[0];
  for (const { speaker } of live.turns) {
    if (
      speaker.type !== "TEAM" ||
      speaker.nameDisputed ||
      !speaker.userId ||
      speaker.diarizationIndices.some(
        (index) => mappings[index]?.speaker.type === "EXTERNAL"
      ) ||
      (userId && speaker.userId !== userId)
    ) {
      return;
    }
    userId = speaker.userId;
  }
  const member = userId ? members.get(userId) : undefined;
  if (member?.role !== "participant") {
    return;
  }
  if (
    active.length === 1 ||
    (live.substantial &&
      live.turns.some(
        (turn) => calculateTextSimilarity(segment.text, turn.text) >= 0.3
      ))
  ) {
    return member.name;
  }
}

function alignedContact(
  turns: Utterance[],
  mappings: Record<string, SessionStateSpeakerMapping>
): SessionStateSpeakerMapping | undefined {
  let match: SessionStateSpeakerMapping | undefined;
  for (const { speaker, text } of turns) {
    const index = speaker.diarizationIndices?.[0];
    const current = index === undefined ? undefined : mappings[index];
    if (
      !current?.clientMemberId ||
      speaker.type !== "EXTERNAL" ||
      speaker.userId ||
      speaker.nameDisputed ||
      spokenNameEvidence(text, current.speaker.name) === "different" ||
      speaker.diarizationIndices.length !== 1 ||
      speaker.speakerId !== current.speaker.speakerId ||
      (match && current.speaker.speakerId !== match.speaker.speakerId)
    ) {
      return;
    }
    match = current;
  }
  return match;
}

// Keep an introduction on the live voice that actually overlaps the audio.
// A denial disputes every fragment of that turn. A later matching name
// cannot be applied to audio that preceded the introduction.
function alignBatch(
  segments: BatchUtteranceSegment[],
  turns: Utterance[],
  mappings: Record<string, SessionStateSpeakerMapping>
) {
  const evidence = new Map<Utterance, string>();
  const aligned = segments.map((segment) => {
    const live =
      segment.channel === 1 &&
      !segment.unresolvedSpeaker &&
      segment.duration > 0
        ? alignedTurns(segment, turns)
        : { turns: [], substantial: false };
    const contact = live.substantial
      ? alignedContact(live.turns, mappings)
      : undefined;
    if (contact) {
      const signal = spokenNameEvidence(segment.text, contact.speaker.name);
      for (const turn of live.turns) {
        if (
          signal === "different" ||
          (signal === "same" &&
            segment.timestamp <= turn.startOffset &&
            !evidence.has(turn))
        ) {
          evidence.set(turn, segment.text);
        }
      }
    }
    return { segment, live, contact };
  });
  return { aligned, evidence };
}

function correlateSingleSegment(
  segment: BatchUtteranceSegment,
  vadIntervals: VadInterval[],
  members: Map<string, SessionStateTeamMember>,
  live: ReturnType<typeof alignedTurns>,
  connectionStartTime: number,
  effectiveHostName: string,
  speakerMappings: Record<string, SessionStateSpeakerMapping>,
  contact: SessionStateSpeakerMapping | undefined,
  clientName?: string
): { name: string; type: "TEAM" | "EXTERNAL"; clientMemberId?: string } {
  if (segment.channel === 0) {
    return { name: effectiveHostName, type: "TEAM" };
  }
  if (
    segment.channel !== 1 ||
    segment.unresolvedSpeaker ||
    !(segment.duration > 0)
  ) {
    return { name: "Unknown speaker", type: "EXTERNAL" };
  }
  if (contact) {
    return {
      name: contact.speaker.name,
      type: "EXTERNAL",
      clientMemberId: contact.clientMemberId,
    };
  }
  const active = activeParticipants(
    connectionStartTime + segment.timestamp * 1000,
    segment.duration * 1000,
    vadIntervals,
    members
  );
  const participant = alignedParticipant(
    segment,
    live,
    active,
    members,
    speakerMappings
  );
  if (participant) {
    return { name: participant, type: "TEAM" };
  }
  return translateBatchSpeakerName(
    segment.speaker,
    segment.channel,
    clientName
  );
}

// Rebuild dispute windows for older transcripts and for speech outside the
// live ring buffer. Keep the original speaker metadata for team correlation.
function blockedContacts(
  turns: Utterance[],
  mappings: Record<string, SessionStateSpeakerMapping>,
  evidence: Map<Utterance, string>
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
    const judged = names.reidentify(
      first.sessionId,
      history.map((turn) =>
        evidence.has(turn)
          ? { ...turn, text: evidence.get(turn) ?? turn.text }
          : turn
      ),
      contact.speaker
    );
    for (const [index, turn] of history.entries()) {
      if (judged[index]?.speaker.nameDisputed) {
        blocked.add(turn);
      }
    }
  }
  return blocked;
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

  const { aligned, evidence } = alignBatch(
    nonEchoSegments,
    liveUtterances,
    sessionState.speakerMappings
  );
  const blocked = blockedContacts(
    liveUtterances,
    sessionState.speakerMappings,
    evidence
  );
  return aligned.map(({ segment, live, contact }) => {
    const correlated = correlateSingleSegment(
      segment,
      vadIntervals,
      teamMemberMap,
      live,
      connectionStartTime,
      effectiveHostName,
      sessionState.speakerMappings,
      live.turns.some((turn) => blocked.has(turn)) ? undefined : contact,
      clientName
    );
    return {
      ...segment,
      speaker: correlated.name,
      speakerType: correlated.type,
      clientMemberId: correlated.clientMemberId,
    };
  });
}
