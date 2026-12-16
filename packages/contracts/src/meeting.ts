import { z } from "zod";

const id = z.string().trim().min(1).max(256);
const counter = z.int().nonnegative();
const channel = z.union([z.literal(0), z.literal(1)]);
const version = z.literal(1);
const envelope = { version, meetingId: id, generation: z.int().positive() };
const command = { ...envelope, commandId: id };
export const sessionCommand = z.discriminatedUnion("kind", [
  z.strictObject({ ...command, kind: z.literal("end") }),
  z.strictObject({
    ...command,
    kind: z.literal("resume"),
    nextMicSample: counter,
    nextSystemSample: counter,
  }),
  z.strictObject({
    ...command,
    kind: z.literal("rendered"),
    alertId: id,
    renderedAtMs: counter,
  }),
]);

export const audioFrame = z.strictObject({
  ...envelope,
  channel,
  sequence: counter,
  offsetSamples: counter,
  capturedAtMs: counter,
  pcm: z.instanceof(Uint8Array).refine((data) => data.byteLength === 1024),
});

const range = {
  channel,
  offsetSamples: counter,
  lengthSamples: z.int().positive(),
};
export const meetingEvent = z.discriminatedUnion("kind", [
  z.strictObject({
    ...envelope,
    kind: z.literal("recorded"),
    channel,
    nextSample: counter,
  }),
  z.strictObject({ ...envelope, kind: z.literal("gap"), ...range }),
  z.strictObject({
    ...envelope,
    kind: z.literal("turn"),
    ...range,
    id,
    revision: z.int().positive(),
    text: z.string().trim().min(1),
    speaker: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("team"), userId: id }),
      z.strictObject({ kind: z.literal("external"), speakerId: id }),
      z.strictObject({ kind: z.literal("unknown") }),
    ]),
  }),
  z.strictObject({
    ...envelope,
    kind: z.literal("alert"),
    id,
    category: z.enum(["policy", "contradiction", "risk", "commitment"]),
    evidence: z.array(id).min(1),
    recipients: z.array(id).min(1).max(15),
    message: z.string().trim().min(1),
    expiresAtMs: counter,
  }),
]);

const job = { version, meetingId: id, orgId: id, revision: z.int().positive() };
export const processingJob = z.discriminatedUnion("stage", [
  z.strictObject({ ...job, stage: z.literal("transcribe"), channel }),
  z.strictObject({
    ...job,
    stage: z.enum(["reconcile", "summary", "index", "cleanup"]),
  }),
]);
export type SessionCommand = z.infer<typeof sessionCommand>;
export type AudioFrame = z.infer<typeof audioFrame>;
export type MeetingEvent = z.infer<typeof meetingEvent>;
export type ProcessingJob = z.infer<typeof processingJob>;

const stages = {
  TRANSCRIBE_MIC: { stage: "transcribe", channel: 0 },
  TRANSCRIBE_SYSTEM: { stage: "transcribe", channel: 1 },
  RECONCILE: { stage: "reconcile" },
  SUMMARY: { stage: "summary" },
  INDEX: { stage: "index" },
  CLEANUP: { stage: "cleanup" },
} as const;

export function jobFromOutbox(row: {
  orgId: string;
  meetingId: string;
  revision: number;
  stage: keyof typeof stages;
}): ProcessingJob {
  return processingJob.parse({
    version: 1,
    orgId: row.orgId,
    meetingId: row.meetingId,
    revision: row.revision,
    ...stages[row.stage],
  });
}
