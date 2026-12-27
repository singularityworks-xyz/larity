import { expect, test } from "bun:test";
import {
  audioFrame,
  jobFromOutbox,
  meetingEvent,
  processingJob,
  sessionCommand,
} from "./meeting";

const envelope = { version: 1, meetingId: "m", generation: 1 };
test("no client-supplied authority or mismatched protocol", () => {
  const command = { ...envelope, kind: "end", commandId: "close-1" };
  expect(sessionCommand.safeParse(command).success).toBe(true);
  for (const extra of [
    { role: "host" },
    { orgId: "another" },
    { version: 2 },
    { generation: 0 },
  ]) {
    expect(sessionCommand.safeParse({ ...command, ...extra }).success).toBe(
      false
    );
  }
});
test("audio carries a sample position independent of delivery time", () => {
  const frame = {
    ...envelope,
    sequence: 0,
    channel: 1,
    offsetSamples: 0,
    capturedAtMs: 123,
    pcm: new Uint8Array(1024),
  };
  expect(audioFrame.parse(frame).pcm).toBe(frame.pcm);
  for (const extra of [
    { channel: 2 },
    { sequence: -1 },
    { offsetSamples: 1.5 },
    { pcm: new Uint8Array(3) },
  ]) {
    expect(audioFrame.safeParse({ ...frame, ...extra }).success).toBe(false);
  }
});
test("alerts need evidence and an explicit audience", () => {
  const event = {
    ...envelope,
    kind: "alert",
    id: "a",
    category: "policy",
    evidence: ["turn-1"],
    recipients: ["user"],
    message: "Approval required",
    expiresAtMs: 1200,
  };
  expect(meetingEvent.safeParse(event).success).toBe(true);
  for (const extra of [
    { evidence: [] },
    { recipients: [] },
    { category: "tone" },
  ]) {
    expect(meetingEvent.safeParse({ ...event, ...extra }).success).toBe(false);
  }
});
test("worker stages identify their input revision", () => {
  const job = {
    version: 1,
    meetingId: "m",
    orgId: "o",
    revision: 1,
    stage: "transcribe",
    channel: 0,
  };
  expect(processingJob.safeParse(job).success).toBe(true);
  expect(processingJob.safeParse({ ...job, revision: 0 }).success).toBe(false);
  expect(processingJob.safeParse({ ...job, stage: "summary" }).success).toBe(
    false
  );
});

test("each durable channel maps to a distinct transcription job", () => {
  const scope = { orgId: "org", meetingId: "m", revision: 3 };
  expect(jobFromOutbox({ ...scope, stage: "TRANSCRIBE_MIC" })).toEqual({
    ...scope,
    version: 1,
    stage: "transcribe",
    channel: 0,
  });
  expect(jobFromOutbox({ ...scope, stage: "TRANSCRIBE_SYSTEM" })).toEqual({
    ...scope,
    version: 1,
    stage: "transcribe",
    channel: 1,
  });
  expect(jobFromOutbox({ ...scope, stage: "CLEANUP" })).toEqual({
    ...scope,
    version: 1,
    stage: "cleanup",
  });
});
