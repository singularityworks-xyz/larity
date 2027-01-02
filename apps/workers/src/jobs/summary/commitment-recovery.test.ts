import { expect, test } from "bun:test";
import type { Utterance } from "meeting-mode";
import { reconcileCommitments } from "./commitment-recovery";
import type { RedisCommitment, SessionLedger } from "./commitments";
import type { ExtractedImportantPoint } from "./extraction-llm";

const person = {
  speakerId: "s",
  userId: "member",
  name: "Host",
  type: "TEAM" as const,
  confidence: 1,
  isCurrentUser: true,
  diarizationIndices: [0],
};
const known: RedisCommitment = {
  id: "old",
  speaker: person,
  statement: "I will send a draft.",
  status: "confirmed",
  topicId: "topic",
  type: "general",
  timestamp: 0,
  utteranceId: "u0",
};
const promise = "I will update the budget tomorrow.";
const turn: Utterance = {
  channel: 0,
  sessionId: "room",
  utteranceId: "u1",
  speaker: person,
  text: promise,
  timestamp: 6000,
  startOffset: 6,
  duration: 3,
  wordCount: 6,
  confidenceScore: 1,
  mergedCount: 1,
};
const ledger: SessionLedger = {
  commitments: [known],
  revisions: [],
  sources: [{ turn, eligible: true }],
};
const segment = {
  channel: 0,
  speaker: "Host",
  type: "TEAM" as const,
  text: promise,
  timestamp: 6,
  duration: 3,
};
const item: ExtractedImportantPoint = {
  category: "COMMITMENT",
  speakerHint: "Host",
  content: "I will update the budget.",
  transcriptEvidence: `[Host]: ${promise}`,
};
const members = new Set(["member"]);
const revision = {
  channel: 0,
  utteranceId: turn.utteranceId,
  duration: 3,
  startOffset: 6,
  original: promise,
  remaining: "",
  replacement: "I retract that.",
  replacementId: "u2",
};

test("mixed live and batch commitments recover one missing turn, with stable evidence on retries", () => {
  const other = { category: "INSIGHT" as const, content: "New project." };
  const raw = [item, { ...item, content: "Different paraphrase." }, other];
  const result = reconcileCommitments(ledger, raw, [segment], members);
  expect(result.importantPoints).toEqual([other]);
  expect(result.commitments).toHaveLength(2);
  expect(result.commitments[0]).toEqual(known);
  expect(result.commitments[1]).toMatchObject({
    statement: promise,
    status: "tentative",
    speaker: { userId: "member" },
    utteranceId: "u1",
  });
  expect(result.stats).toMatchObject({ recovered: 1, duplicate: 1 });
  expect(reconcileCommitments(ledger, raw, [segment], members)).toEqual(result);
  expect(
    reconcileCommitments(
      { ...ledger, commitments: result.commitments },
      raw,
      [segment],
      members
    ).commitments
  ).toEqual(result.commitments);
  expect(ledger.commitments).toHaveLength(1);
});

test("prior, contradicted, superseded, corrected or private sources cannot return as unversioned commitments", () => {
  for (const status of ["confirmed", "contradicted", "superseded"]) {
    const original = { ...known, status, utteranceId: "u1" };
    expect(
      reconcileCommitments(
        { ...ledger, commitments: [original] },
        [item],
        [segment],
        members
      ).commitments
    ).toEqual([original]);
  }
  for (const source of [
    { ...ledger, sources: [{ turn, eligible: false }] },
    { ...ledger, revisions: [revision] },
    {
      ...ledger,
      revisions: [
        { ...revision, utteranceId: "elsewhere", replacementId: "u1" },
      ],
    },
  ]) {
    expect(
      reconcileCommitments(source, [item], [segment], members).commitments
    ).toEqual([known]);
  }
  const withdrawn = reconcileCommitments(
    { ...ledger, commitments: [], revisions: [revision] },
    [item],
    [segment],
    members
  );
  expect(withdrawn.commitments).toEqual([]);
  expect(withdrawn.importantPoints).toEqual([]);
});

test("unverified, ambiguous or misaligned extractions stay out and are counted", () => {
  for (const uncertain of [
    { ...item, transcriptEvidence: undefined },
    { ...item, transcriptEvidence: "[Host]: I will update the budget." },
    { ...item, transcriptEvidence: `[Guest]: ${promise}` },
    { ...item, speakerHint: "Guest" },
  ]) {
    const result = reconcileCommitments(
      ledger,
      [uncertain],
      [segment],
      members
    );
    expect(result.commitments).toEqual([known]);
    expect(result.stats?.unverified).toBe(1);
  }
  for (const turns of [
    [segment, segment],
    [{ ...segment, type: "EXTERNAL" as const }],
    [{ ...segment, channel: 1 }],
    [{ ...segment, timestamp: 22 }],
    [{ ...segment, text: "I won't update the budget tomorrow." }],
  ]) {
    expect(
      reconcileCommitments(ledger, [item], turns, members).commitments
    ).toEqual([known]);
  }
  expect(
    reconcileCommitments(
      {
        ...ledger,
        sources: [
          ...(ledger.sources ?? []),
          { turn: { ...turn, utteranceId: "u3" }, eligible: true },
        ],
      },
      [item],
      [segment],
      members
    ).commitments
  ).toEqual([known]);
  expect(
    reconcileCommitments(ledger, [item], [segment], new Set()).commitments
  ).toEqual([known]);
});

test("keep legacy no-ledger extraction and never assign a remote promise by matching a name", () => {
  const raw = reconcileCommitments(
    { commitments: [], revisions: [] },
    [item],
    [segment],
    members
  );
  expect(raw.importantPoints).toEqual([item]);
  const remote = {
    ...turn,
    channel: 1,
    speaker: {
      ...person,
      type: "EXTERNAL" as const,
      userId: undefined,
      isCurrentUser: false,
    },
  };
  const transcript = [{ ...segment, channel: 1, type: "EXTERNAL" as const }];
  const result = reconcileCommitments(
    { ...ledger, sources: [{ turn: remote, eligible: true }] },
    [item],
    transcript,
    members
  );
  expect(result.commitments).toHaveLength(2);
  expect(result.commitments[1]?.speaker.name).toBeUndefined();
  expect(result.commitments[1]?.speaker.userId).toBeUndefined();
  for (const changes of [{ confidence: 0 }, { nameDisputed: true }]) {
    const source = {
      turn: { ...remote, speaker: { ...remote.speaker, ...changes } },
      eligible: true,
    };
    expect(
      reconcileCommitments(
        { ...ledger, sources: [source] },
        [item],
        transcript,
        members
      ).commitments
    ).toEqual([known]);
  }
});

test("alternate live segmentation cannot restore a corrected term or duplicate a withdrawn statement", () => {
  const original = {
    ...known,
    statement: promise,
    utteranceId: "fragment",
    status: "superseded",
  };
  const first = reconcileCommitments(
    { ...ledger, commitments: [original] },
    [item],
    [segment],
    members
  );
  expect(first.commitments).toEqual([original]);
  const second = reconcileCommitments(
    {
      ...ledger,
      commitments: [],
      revisions: [{ ...revision, utteranceId: "other" }],
    },
    [item],
    [segment],
    members
  );
  expect(second.commitments).toEqual([]);
  expect(second.importantPoints).toEqual([]);
});

test("a source and speaker are independently verified even when a fake label creates the same citation", () => {
  const ambiguous = {
    ...segment,
    speaker: "Host]: I will",
    text: "update the budget tomorrow.",
  };
  const alternate = {
    ...turn,
    speaker: { ...person, name: "Host]: I will" },
    text: "update the budget tomorrow.",
  };
  const evidence = "[Host]: I will]: update the budget tomorrow.";
  const unsafe = {
    ...item,
    speakerHint: ambiguous.speaker,
    transcriptEvidence: evidence,
  };
  const original = { ...turn, text: "I will]: update the budget tomorrow." };
  const invalid = reconcileCommitments(
    { ...ledger, sources: [{ turn: original, eligible: true }] },
    [unsafe],
    [ambiguous],
    members
  );
  expect(invalid.commitments).toEqual([known]);
  const mismatched = reconcileCommitments(
    { ...ledger, sources: [{ turn: alternate, eligible: true }] },
    [{ ...unsafe, speakerHint: "Host" }],
    [{ ...segment, text: original.text }],
    members
  );
  expect(mismatched.commitments).toEqual([known]);
});
