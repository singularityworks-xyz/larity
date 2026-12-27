import { prisma } from "@larity/db/client";
import type { Prisma } from "@larity/db/prisma";
import { type Segment, validateRecording } from "@larity/infra/recording";
import {
  createS3Client,
  GetObjectCommand,
  getS3Config,
  type S3Client,
} from "@larity/infra/s3";
import type { TranscribeJobData } from "@larity/jobs";
import {
  type BatchTranscriptionResult,
  transcribeAudioBuffer,
} from "@larity/stt";

const rate = 16_000;
const maxBytes = rate * 2 * 300;
type Utterance = BatchTranscriptionResult["utterances"][number];

function validSpan(span: Pick<Utterance, "start" | "end" | "confidence">) {
  return (
    Number.isFinite(span.start) &&
    span.start >= 0 &&
    Number.isFinite(span.end) &&
    span.end > span.start &&
    Number.isFinite(span.confidence) &&
    span.confidence >= 0 &&
    span.confidence <= 1
  );
}

function validVoice(id: number) {
  return Number.isSafeInteger(id) && id >= -1;
}

function validUtterance(turn: Utterance) {
  return (
    turn &&
    validSpan(turn) &&
    typeof turn.text === "string" &&
    turn.text.trim().length > 0 &&
    validVoice(turn.speaker) &&
    (turn.words === undefined ||
      (Array.isArray(turn.words) &&
        turn.words.every(
          (word) =>
            word &&
            validSpan(word) &&
            typeof word.word === "string" &&
            (word.speaker === undefined || validVoice(word.speaker)) &&
            (word.punctuated_word === undefined ||
              typeof word.punctuated_word === "string")
        )))
  );
}

function savedChannel(value: unknown) {
  if (value === null || value === undefined) {
    return;
  }
  const channel = value as BatchTranscriptionResult;
  if (
    !(
      Array.isArray(channel.utterances) &&
      channel.utterances.every(validUtterance)
    )
  ) {
    throw new Error("Invalid saved transcription");
  }
  return channel;
}

async function readChannel(
  s3: S3Client,
  bucket: string,
  segments: Segment[],
  prefix: string,
  cutoff: number
) {
  const utterances: Utterance[] = [];
  let parts: Buffer[] = [];
  let bytes = 0;
  let start = 0;
  let nextSpeaker = 0;
  async function submit() {
    if (!bytes) {
      return;
    }
    const audio = Buffer.concat(parts, bytes);
    parts = [];
    bytes = 0;
    if (Date.now() >= cutoff) {
      throw new Error("Recording retention elapsed");
    }
    const result = await transcribeAudioBuffer(audio);
    const speakers = new Map<number, number>();
    function identity(local: number) {
      if (!Number.isInteger(local) || local < 0) {
        return -1;
      }
      const existing = speakers.get(local);
      if (existing !== undefined) {
        return existing;
      }
      const id = nextSpeaker++;
      speakers.set(local, id);
      return id;
    }
    for (const u of result.utterances) {
      utterances.push({
        ...u,
        speaker: identity(u.speaker),
        start: start + u.start,
        end: start + u.end,
        words: u.words?.map((w) => ({
          ...w,
          speaker: w.speaker === undefined ? undefined : identity(w.speaker),
          start: start + w.start,
          end: start + w.end,
        })),
      });
    }
  }
  for (const row of segments) {
    if (!row.objectKey) {
      await submit();
      continue;
    }
    const size = row.lengthSamples * 2;
    if (!row.objectKey.startsWith(prefix) || size > maxBytes) {
      throw new Error("Invalid recording object");
    }
    if (bytes + size > maxBytes) {
      await submit();
    }
    if (!bytes) {
      start = Number(row.offsetSamples) / rate;
    }
    const remaining = cutoff - Date.now();
    if (remaining <= 0) {
      throw new Error("Recording retention elapsed");
    }
    const object = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: row.objectKey }),
      { abortSignal: AbortSignal.timeout(Math.min(15_000, remaining)) }
    );
    if (!object.Body || object.ContentLength !== size) {
      throw new Error("Incomplete recording object");
    }
    const part = Buffer.from(await object.Body.transformToByteArray());
    if (part.length !== size) {
      throw new Error("Truncated recording object");
    }
    parts.push(part);
    bytes += size;
  }
  await submit();
  return { utterances };
}

export async function fetchAndTranscribeAudio({
  orgId,
  meetingId,
  sessionId,
  s3Prefix,
}: TranscribeJobData) {
  const runtime = await prisma.meetingRuntime.findFirstOrThrow({
    where: {
      meetingId,
      sessionId,
      meeting: { client: { orgId } },
      state: { in: ["SEALED", "PROCESSING", "READY", "PARTIAL", "FAILED"] },
    },
    include: { segments: true, stages: true },
  });
  if (s3Prefix !== `${orgId}/${meetingId}`) {
    throw new Error("Invalid recording prefix");
  }
  const { revision } = runtime;
  const tasks = runtime.stages.filter(
    (t) =>
      t.revision === revision &&
      (t.stage === "TRANSCRIBE_MIC" || t.stage === "TRANSCRIBE_SYSTEM")
  );
  const mic = tasks.find((t) => t.stage === "TRANSCRIBE_MIC");
  const system = tasks.find((t) => t.stage === "TRANSCRIBE_SYSTEM");
  if (tasks.length !== 2 || !mic || !system) {
    throw new Error("Missing channel stages");
  }
  if (mic.finishedAt && system.finishedAt) {
    return null;
  }
  if (
    mic.finishedAt ||
    system.finishedAt ||
    !runtime.deleteBy ||
    (runtime.state !== "SEALED" && runtime.state !== "PROCESSING")
  ) {
    throw new Error("Inactive transcription");
  }
  // Retention applies to audio. A crash can leave both durable text results
  // waiting for the same revision's transactional transcript merge.
  const saved = [
    savedChannel(mic.result),
    savedChannel(system.result),
  ] as const;
  if (saved[0] && saved[1]) {
    return { ch0Result: saved[0], ch1Result: saved[1], revision };
  }
  const cutoff = runtime.deleteBy.getTime() - 300_000;
  if (
    cutoff <= Date.now() ||
    runtime.stages.some((t) => t.stage === "CLEANUP" && t.finishedAt)
  ) {
    throw new Error("Recording retention elapsed");
  }
  const { channels } = validateRecording(
    runtime.manifest,
    runtime.segments,
    "stereo"
  );
  const client = createS3Client();
  const { bucket } = getS3Config();
  async function channel(id: 0 | 1) {
    const stage = id === 0 ? "TRANSCRIBE_MIC" : "TRANSCRIBE_SYSTEM";
    if (saved[id]) {
      return saved[id];
    }
    const result = await readChannel(
      client,
      bucket,
      channels[id],
      `${s3Prefix}/`,
      cutoff
    );
    await prisma.meetingStage.update({
      where: { meetingId_revision_stage: { meetingId, revision, stage } },
      data: {
        result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue,
      },
    });
    return result;
  }
  try {
    const [a, b] = await Promise.allSettled([channel(0), channel(1)]);
    if (a.status === "rejected") {
      throw a.reason;
    }
    if (b.status === "rejected") {
      throw b.reason;
    }
    return { ch0Result: a.value, ch1Result: b.value, revision };
  } finally {
    client.destroy();
  }
}
