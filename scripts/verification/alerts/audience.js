import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { handleAlertChannel } from "../../../apps/realtime/src/events/redis/meeting-forwarding";
import { createMembershipSweep } from "../../../apps/realtime/src/events/redis/membership-sweep";
import {
  addConnection,
  removeConnection,
} from "../../../apps/realtime/src/sessions/session";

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
        speaker: { type: "TEAM", confidence: 1, userId: user.id },
      })
    );
  try {
    const revalidate = createMembershipSweep();
    await revalidate();
    assert.deepEqual(closed, []);
    await Promise.all([send("shared"), send("private", true)]);
    assert.deepEqual(owner, ["shared"]);
    assert.deepEqual(listener, ["shared", "private"]);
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
    assert.deepEqual(listener, ["shared", "private"]);
    assert.deepEqual(owner, [
      "shared",
      "after-demotion",
      "after-removal",
      "shared",
    ]);
    // No message was sent for the direct SQL removal. Check bulk recovery.
    await revalidate();
    assert.deepEqual(closed, [[user.id, 1008]]);
    console.log(
      "Verified live SQL role changes, removed viewers, withdrawal audiences and missed removal recovery"
    );
  } finally {
    removeConnection(sessionId, user.id);
    removeConnection(sessionId, host);
  }
}
