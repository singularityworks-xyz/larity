import type { Utterance } from "meeting-mode";
import type { RedisCommitment, SessionLedger } from "./commitments";
import type { ExtractedImportantPoint } from "./extraction-llm";

interface Segment {
  channel: number;
  duration: number;
  speaker: string;
  text: string;
  timestamp: number;
  type?: "TEAM" | "EXTERNAL";
}

const spaces = /\s+/gu;
const endPeriod = /\.$/u;
function key(value: string) {
  return value.trim().replace(spaces, " ").replace(endPeriod, "");
}

// Repeated quotations are ambiguous. Never choose a person or a turn by
// taking the first match, even if the other source was marked ineligible.
function unique<T>(items: T[], quote: (item: T) => string) {
  const index = new Map<string, T | null>();
  for (const item of items) {
    const id = key(quote(item));
    index.set(id, index.has(id) ? null : item);
  }
  return index;
}

function aligned(turn: Utterance, segment: Segment, members: Set<string>) {
  const { speaker } = turn;
  return (
    turn.channel === segment.channel &&
    speaker.name === segment.speaker &&
    key(turn.text) === key(segment.text) &&
    turn.startOffset < segment.timestamp + segment.duration &&
    turn.startOffset + turn.duration > segment.timestamp &&
    speaker.type === segment.type &&
    speaker.confidence > 0 &&
    !speaker.nameDisputed &&
    (speaker.type === "TEAM"
      ? !!speaker.userId && members.has(speaker.userId)
      : !speaker.userId)
  );
}

function statement(speaker: RedisCommitment["speaker"], text: string) {
  return JSON.stringify([
    speaker.type,
    speaker.userId ?? speaker.speakerId,
    key(text),
  ]);
}

function recover(turn: Utterance): RedisCommitment {
  const { speaker, utteranceId } = turn;
  return {
    id: `sealed:${utteranceId}`,
    utteranceId,
    topicId: turn.topicId ?? "general",
    timestamp: turn.timestamp,
    statement: turn.text,
    status: "tentative",
    type: "general",
    // Downstream persistence can resolve a hint by name. Never let a remote
    // display name bind the commitment to a workspace member.
    speaker: {
      speakerId: speaker.speakerId,
      type: speaker.type,
      userId: speaker.userId,
      name: speaker.type === "TEAM" ? speaker.name : undefined,
    },
  };
}

export function reconcileCommitments(
  ledger: SessionLedger,
  points: ExtractedImportantPoint[],
  segments: Segment[],
  members: Set<string>
) {
  const { sources, revisions } = ledger;
  const commitments = [...ledger.commitments];
  if (
    !(sources && (sources.length || revisions.length || commitments.length))
  ) {
    return {
      commitments,
      importantPoints: points.filter(
        (p) => !commitments.length || p.category !== "COMMITMENT"
      ),
    };
  }
  const transcript = unique(segments, (s) => `[${s.speaker}]: ${s.text}`);
  const canonical = unique(
    sources,
    ({ turn: t }) => `[${t.speaker.name}]: ${t.text}`
  );
  const covered = new Set(commitments.map((c) => c.utteranceId));
  const prior = new Set(
    commitments.map((c) => statement(c.speaker, c.statement))
  );
  // IDs can differ across segmentation boundaries. Both the original and
  // replacement remain under the correction ledger's authority.
  const edited = new Set(
    revisions.flatMap((r) => [r.utteranceId, r.replacementId])
  );
  const revised = new Set(
    revisions.flatMap((r) => [key(r.original), key(r.replacement)])
  );
  const stats = { recovered: 0, unverified: 0, duplicate: 0 };
  const importantPoints: ExtractedImportantPoint[] = [];
  for (const p of points) {
    if (p.category !== "COMMITMENT") {
      importantPoints.push(p);
      continue;
    }
    // The generator rewrites content. Require its literal turn citation in
    // both transcripts and persist only the original canonical statement.
    const id =
      typeof p.transcriptEvidence === "string" ? key(p.transcriptEvidence) : "";
    const source = canonical.get(id);
    const segment = transcript.get(id);
    if (
      source &&
      (covered.has(source.turn.utteranceId) ||
        prior.has(statement(source.turn.speaker, source.turn.text)))
    ) {
      stats.duplicate++;
      continue;
    }
    if (
      !(source?.eligible && segment) ||
      edited.has(source.turn.utteranceId) ||
      revised.has(key(source.turn.text)) ||
      (p.speakerHint != null && p.speakerHint !== segment.speaker) ||
      !aligned(source.turn, segment, members)
    ) {
      stats.unverified++;
      continue;
    }
    covered.add(source.turn.utteranceId);
    commitments.push(recover(source.turn));
    stats.recovered++;
  }
  return { commitments, importantPoints, stats };
}
