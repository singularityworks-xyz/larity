import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { MeetingService } from "../../../apps/control/src/features/meetings/meeting.service";
import { MeetingInsightsService } from "../../../apps/control/src/features/meetings/review/meeting-insights.service";
import { TranscriptService } from "../../../apps/control/src/features/meetings/review/transcript.service";
import { MeetingParticipantService as roster } from "../../../apps/control/src/features/meetings/sessions/meeting-participant.service";
import { meetingSessionService } from "../../../apps/control/src/features/meetings/sessions/meeting-session.service";
import { verifyDirectory } from "./directory";
import { verifyRecords } from "./records";

export async function verifyMembership({ sessionId, meetingId }, host) {
  const other = await prisma.org.create({
    data: { name: "Other", slug: crypto.randomUUID() },
  });
  const [peer, admin, outsider] = Array.from({ length: 3 }, () =>
    crypto.randomUUID()
  );
  await prisma.user.createMany({
    data: [peer, admin, outsider].map((id) => ({
      id,
      name: "Test",
      email: `${id}@example.invalid`,
      role: id === admin ? "ADMIN" : "MEMBER",
      orgId: id === outsider ? other.id : host.orgId,
    })),
  });
  const { clientId } = await prisma.meeting.findUniqueOrThrow({
    where: { id: meetingId },
    select: { clientId: true },
  });
  const moved = await verifyDirectory(clientId, host, peer, admin, outsider);
  assert.equal(await MeetingService.delete(meetingId, host.id), false);
  const join = (id) => meetingSessionService.join(sessionId, id);
  const denied = (id) => assert.rejects(join(id), { code: "UNAUTHORIZED" });
  const invite = (id, role = "PARTICIPANT") =>
    roster.create({ meetingId, userId: id, role }, host.id);
  const read = (id) => TranscriptService.findByMeeting(meetingId, id);
  const checkPrivate = async (id) => {
    assert.equal(await read(id), null);
    assert.equal(await MeetingService.findById(meetingId, id), null);
    assert.equal(await MeetingService.getProcessingStatus(meetingId, id), null);
    assert.equal(await MeetingInsightsService.getInsights(meetingId, id), null);
  };
  const status = (id) => meetingSessionService.getStatus(sessionId, id);
  const configure = (id) =>
    meetingSessionService.updateConfig(sessionId, id, {
      allowNameCustomization: false,
    });
  await configure(host.id);
  assert.equal((await status(host.id)).sessionId, sessionId);
  assert.equal(await status(outsider), null);
  const key = redisKeys.sessionParticipants(sessionId);
  assert.equal((await join(host.id)).role, "host");
  const [owner] = await roster.findByMeeting(meetingId, host.id);
  assert.equal(owner.userId, host.id);
  assert.equal(await roster.remove(owner.id, admin), null);
  await denied(outsider);
  assert.equal(await invite(outsider), null);
  const content = "Only members of this meeting can read this.";
  await TranscriptService.create(
    { meetingId, format: "RAW", content },
    host.id
  );
  await checkPrivate(outsider);
  await checkPrivate(admin);
  // Two requests may start with the same empty roster. Only one row may survive.
  const concurrent = await Promise.all([join(peer), join(peer)]);
  assert(concurrent.every((result) => result.role === "participant"));
  assert.equal((await status(peer)).meetingId, meetingId);
  assert.equal(
    (await meetingSessionService.getByMeetingId(meetingId, peer)).sessionId,
    sessionId
  );
  await assert.rejects(configure(peer), { code: "UNAUTHORIZED" });
  await assert.rejects(meetingSessionService.end({ sessionId }, peer), {
    code: "UNAUTHORIZED",
  });
  assert.equal((await join(peer)).allowNameCustomization, false);
  const members = await roster.findByMeeting(meetingId, peer);
  assert.equal(members.length, 2);
  const attendee = members.find((p) => p.userId === peer);
  assert.equal(await roster.update(attendee.id, { role: "HOST" }, peer), null);
  assert.equal((await read(peer)).content, content);
  assert.equal(await TranscriptService.delete(meetingId, peer), null);
  assert.equal(await redis.sismember(key, peer), 1);
  const afterRemoval = await verifyRecords(
    meetingId,
    host,
    peer,
    admin,
    outsider
  );
  await roster.update(attendee.id, { role: "OBSERVER" }, host.id);
  assert.equal(await redis.sismember(key, peer), 0);
  await denied(peer);
  assert.equal(await status(peer), null);
  assert.equal((await read(peer)).content, content);
  await roster.remove(attendee.id, host.id);
  await checkPrivate(peer);
  await afterRemoval();
  await denied(peer);
  const fresh = await invite(peer);
  assert.notEqual(fresh.id, attendee.id);
  assert.equal((await join(peer)).role, "participant");
  assert.equal((await read(peer)).content, content);
  await prisma.user.update({ where: { id: peer }, data: { orgId: other.id } });
  await denied(peer);
  await checkPrivate(peer);
  assert.equal(await roster.findByMeeting(meetingId, peer), null);
  await moved();
  console.log(
    "Verified scoped first joins, demotion, revocation, explicit readmission and organization transfer"
  );
}
