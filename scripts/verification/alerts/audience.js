import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { SQL } from "bun";
import { handleAlertChannel } from "../../../apps/realtime/src/events/redis/meeting-forwarding";
import { createMembershipSweep } from "../../../apps/realtime/src/events/redis/membership-sweep";
import {
  addConnection,
  removeConnection,
} from "../../../apps/realtime/src/sessions/session";
import { admissionSql, stopAlertSql } from "../../../infra/admission";

// Keep both connections open throughout. A stale socket cannot make a prior
// invitation count as a current grant. Check the actual SQL used for delivery.
export async function verifyAudience(sessionId, { meetingId, orgId }, host) {
  const user = await prisma.user.create({
    data: {
      name: "Listener",
      orgId,
      email: `${crypto.randomUUID()}@example.invalid`,
    },
  });
  const member = await prisma.meetingParticipant.create({
    data: { meetingId, userId: user.id },
  });
  const closed = [];
  const connect = (userId, role) => {
    const received = [];
    addConnection(sessionId, {
      data: { sessionId, orgId, userId, role },
      close: (code) => closed.push([userId, code]),
      send: (message) => received.push(JSON.parse(message).id),
    });
    return received;
  };
  const owner = connect(host, "host");
  const listener = connect(user.id, "participant");
  const base = `meeting.alert.${sessionId}`;
  const send = (id, personal = false) =>
    handleAlertChannel(
      personal ? `${base}.user.${user.id}` : `${base}.shared`,
      JSON.stringify({
        type: "alert",
        sessionId,
        grouped: true,
        id,
        category: personal ? "risky_commitment" : "policy_violation",
        routing: personal ? "personal" : "shared",
        targetUserId: personal ? user.id : undefined,
        speaker: {
          type: "TEAM",
          confidence: 1,
          userId: user.id,
          diarizationIndices: [1000],
        },
      })
    );
  try {
    const revalidate = createMembershipSweep();
    await revalidate();
    assert.deepEqual(closed, []);
    await Promise.all([send("shared"), send("private", true)]);
    assert.deepEqual(owner, ["shared"]);
    assert.deepEqual(listener, ["shared", "private"]);
    // Keep membership intact while removing just the voice assignment.
    await prisma.meeting.update({
      where: { id: meetingId },
      data: { speakerMappings: { 1000: { speaker: { type: "EXTERNAL" } } } },
    });
    await Promise.all([send("same-member"), send("former-speaker", true)]);
    assert.deepEqual(listener, ["shared", "private", "same-member"]);
    assert.deepEqual(owner, ["shared", "same-member"]);
    await prisma.meetingParticipant.update({
      where: { id: member.id },
      data: { role: "OBSERVER" },
    });
    await send("after-demotion");
    await prisma.meetingParticipant.delete({ where: { id: member.id } });
    await Promise.all([
      send("after-removal"),
      send("personal-after-removal", true),
    ]);
    await handleAlertChannel(
      `${base}.shared`,
      JSON.stringify({ type: "alert_retracted", id: "shared" })
    );
    assert.deepEqual(listener, ["shared", "private", "same-member"]);
    assert.deepEqual(owner, [
      "shared",
      "same-member",
      "after-demotion",
      "after-removal",
      "shared",
    ]);
    // No message was sent for the direct SQL removal. Check bulk recovery.
    await revalidate();
    assert.deepEqual(closed, [[user.id, 1008]]);
    const url = new URL(process.env.DATABASE_URL);
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(url.password, "fixture");
    const where = { id: 1 };
    const { capacity } = await prisma.meetingAdmission.findUniqueOrThrow({
      where,
    });
    const db = new SQL(url.href, { max: 1 });
    try {
      await db.unsafe(admissionSql(null, {})).simple();
      await send("ordinary-pause");
      assert.equal(owner.at(-1), "ordinary-pause");
      await db.unsafe(stopAlertSql()).simple();
      await db.unsafe(stopAlertSql()).simple();
      assert.equal(
        (await prisma.meetingAdmission.findUniqueOrThrow({ where })).capacity,
        0
      );
      await send("incident");
      await revalidate();
      assert.deepEqual(closed, [[user.id, 1008]]);
    } finally {
      await db.close();
      await prisma.meetingAdmission.update({ where, data: { capacity } });
    }
    await send("after-reopen");
    assert.equal(owner.length, 6);
    assert.equal(owner.at(-1), "ordinary-pause");
    console.log(
      "Verified live voice revocation, SQL role changes, removed viewers, withdrawals and missed removal recovery"
    );
  } finally {
    removeConnection(sessionId, user.id);
    removeConnection(sessionId, host);
  }
}
