import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import {
  claimMeeting,
  drainMeeting,
  recordSegment,
  reservedRemoteSpeakers,
  sealMeeting,
} from "@larity/db/meeting-runtime";
import { confirmContact } from "../../../apps/control/src/features/meetings/speaker-confirmation";
import { SpeakerIdentifier } from "../../../packages/meeting-mode/src/transcript/speakers/identifier";
import {
  currentMappings,
  saveRole,
  withoutRevokedIdentity,
} from "../../../packages/meeting-mode/src/transcript/speakers/mappings";

async function verifyRoleChange(sessionId, mappings) {
  const previous = structuredClone(mappings.get(1001).speaker);
  const identifier = new SpeakerIdentifier(sessionId);
  identifier.hydrate(mappings);
  const team = structuredClone(
    identifier.changeParticipantRole("spk_1001", "TEAM")
  );
  assert.equal(team.length, 1);
  await saveRole(sessionId, team);
  const changed = await currentMappings(sessionId);
  assert.equal(changed.get(1001)?.clientMemberId, undefined);
  assert.equal(changed.get(1001)?.speaker.type, "TEAM");
  assert.equal(
    withoutRevokedIdentity(previous, (i) => changed.get(i)).nameDisputed,
    true
  );
  assert.equal(changed.get(1000)?.speaker.name, "Alice Jones");

  const restored = new SpeakerIdentifier(sessionId);
  restored.hydrate(changed);
  await saveRole(
    sessionId,
    restored.changeParticipantRole("spk_1001", "EXTERNAL")
  );
  const after = await currentMappings(sessionId);
  const speaker = after.get(1001)?.speaker;
  assert.equal(speaker?.type, "EXTERNAL");
  assert.equal(speaker.userId, undefined);
  assert.notEqual(speaker.name, previous.name);
  assert.equal(after.get(1000)?.speaker.name, "Alice Jones");
  return team;
}

export async function verifySpeakers(client) {
  const other = await prisma.client.findFirstOrThrow({
    where: { slug: "history-peer", orgId: client.orgId },
  });
  const user = async (name) =>
    prisma.user.create({
      data: {
        name,
        email: `${name}-${crypto.randomUUID()}@example.invalid`,
        orgId: client.orgId,
      },
    });
  const [host, outsider, listener] = await Promise.all(
    ["host", "stranger", "viewer"].map(user)
  );
  const meeting = await prisma.meeting.create({
    data: {
      clientId: client.id,
      title: "Confirm",
      participants: {
        create: [
          { role: "HOST", userId: host.id },
          { role: "OBSERVER", userId: listener.id },
        ],
      },
    },
  });
  const sessionId = crypto.randomUUID();
  const meetingId = meeting.id;
  const lease = await claimMeeting(
    { meetingId, orgId: client.orgId },
    "speaker-fixture"
  );
  assert(lease);
  await prisma.meetingRuntime.update({
    where: { meetingId },
    data: { sessionId },
  });
  const member = async (clientId, name) =>
    prisma.clientMember.create({ data: { clientId, name } });
  const [first, second, foreign] = await Promise.all([
    member(client.id, "Alice Jones"),
    member(client.id, "Sasha Ryan"),
    member(other.id, "External Contact"),
  ]);
  const turn = (index, remote) => ({
    meetingId,
    turnId: `${sessionId}:1:${index}`,
    revision: 1,
    channel: 1,
    offsetSamples: (index - 1000) * 512,
    lengthSamples: 512,
    text: "I am joining",
    speaker: {
      type: remote ? "EXTERNAL" : "TEAM",
      speakerId: `spk_${index}`,
      diarizationIndices: [index],
      isCurrentUser: false,
      name: "Speaker",
      confidence: 0,
    },
  });
  await prisma.canonicalTurn.createMany({
    data: [turn(1000, true), turn(1001, true), turn(1002, false)],
  });
  // A first anonymous turn must not authorize contact assignment after
  // another turn with the same diarization index identifies a teammate.
  await prisma.canonicalTurn.create({
    data: {
      ...turn(1002, true),
      turnId: `${sessionId}:early`,
      offsetSamples: 960,
    },
  });
  const mixed = turn(1001, false);
  await prisma.canonicalTurn.create({
    data: {
      ...mixed,
      turnId: `${sessionId}:team`,
      speaker: { ...mixed.speaker, speakerId: host.id, userId: host.id },
    },
  });
  const confirm = (patch = {}) =>
    confirmContact({
      actorId: host.id,
      meetingOrSession: sessionId,
      index: "spk_1000",
      clientMemberId: first.id,
      ...patch,
    });
  for (const bad of [
    { actorId: outsider.id },
    { actorId: listener.id },
    { clientMemberId: foreign.id },
    { index: "1002" },
    { index: "1001" },
    { index: "1003" },
    { index: "spk_0" },
    { index: "1999" },
    { index: "1000oops" },
  ]) {
    assert.equal(await confirm(bad), null);
  }
  // A superseding speaker correction for the same turn releases the conflict.
  await prisma.canonicalTurn.create({
    data: { ...turn(1001, true), turnId: `${sessionId}:team`, revision: 2 },
  });
  const confirmed = await Promise.all([
    confirm(),
    confirm({
      index: "1001",
      meetingOrSession: meetingId,
      clientMemberId: second.id,
    }),
  ]);
  assert(confirmed.every((r) => r?.sessionId === sessionId));
  assert.equal((await confirm({ index: "1000" }))?.sessionId, sessionId);
  const mappings = await currentMappings(sessionId);
  assert.equal(await reservedRemoteSpeakers(lease, sessionId), 3);
  await assert.rejects(
    reservedRemoteSpeakers({ ...lease, orgId: "wrong" }, sessionId)
  );
  await assert.rejects(
    reservedRemoteSpeakers(
      { ...lease, generation: lease.generation + 1 },
      sessionId
    )
  );
  await assert.rejects(reservedRemoteSpeakers(lease, "other"));
  assert.equal(mappings.size, 2);
  assert.equal(mappings.get(1000)?.speaker.name, "Alice Jones");
  assert.equal(mappings.get(1001)?.speaker.name, "Sasha Ryan");
  const staleRole = await verifyRoleChange(sessionId, mappings);
  await prisma.clientMember.delete({ where: { id: first.id } });
  assert.equal((await currentMappings(sessionId)).has(1000), false);
  assert(await drainMeeting(lease));
  await saveRole(sessionId, staleRole);
  assert.equal(
    (await currentMappings(sessionId)).get(1001)?.speaker.type,
    "EXTERNAL"
  );
  assert.equal(await confirm({ clientMemberId: second.id }), null);
  assert.equal((await currentMappings("unknown")).size, 0);
  assert(
    await recordSegment(lease, {
      kind: "gap",
      reason: "disconnected",
      channel: 1,
      offsetSamples: 0n,
      lengthSamples: 1536,
    })
  );
  assert(await sealMeeting(lease, { version: 1, finalSamples: [0, 1536] }));
  await prisma.meetingStage.updateMany({
    where: { meetingId, stage: "CLEANUP" },
    data: { finishedAt: new Date() },
  });
  await prisma.meeting.delete({ where: { id: meetingId } });
  console.log(
    "Verified participant and tenant scope, concurrent speaker confirmation, role revocation, rehydration and drain fencing"
  );
}
