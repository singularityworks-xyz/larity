import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { reserveMeeting } from "@larity/db/meeting-runtime";

export async function verifyHostSeat(client, host) {
  const userId = host.id;
  const orgId = host.orgId;
  const { id: meetingId } = await prisma.meeting.create({
    data: { title: "Stale host", clientId: client.id },
  });
  const denied = async () => {
    assert.equal(
      await reserveMeeting({ meetingId, orgId }, userId, crypto.randomUUID()),
      null
    );
    assert.equal(
      await prisma.meetingRuntime.findUnique({ where: { meetingId } }),
      null
    );
  };
  await denied();
  const seat = await prisma.meetingParticipant.create({
    data: { meetingId, userId, role: "OBSERVER" },
  });
  await denied();
  await prisma.meetingParticipant.update({
    where: { id: seat.id },
    data: { role: "HOST" },
  });
  await prisma.user.update({ where: { id: userId }, data: { orgId: null } });
  await denied();
  await prisma.user.update({ where: { id: userId }, data: { orgId } });
  const saved = await prisma.meeting.findUniqueOrThrow({
    where: { id: meetingId },
    include: { participants: true },
  });
  assert.equal(saved.status, "SCHEDULED");
  assert.equal(saved.participants[0].role, "HOST");
  assert.equal(saved.participants[0].attendedAt, null);
  console.log(
    "Verified missing, demoted and transferred hosts cannot reserve or recreate authority"
  );
}
