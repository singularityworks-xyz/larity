import assert from "node:assert/strict";
import { clientAccess } from "../../../apps/control/src/features/clients/client-access";
import { PolicyGuardrailService as policies } from "../../../apps/control/src/features/clients/guardrails/policy-guardrail.service";
import { ClientMemberService as directory } from "../../../apps/control/src/features/clients/members/client-member.service";
import { ImportantPointService } from "../../../apps/control/src/features/meeting-records/important-points/important-point.service";
import { recordAccess } from "../../../apps/control/src/features/meeting-records/record-access";
import { MeetingService } from "../../../apps/control/src/features/meetings/meeting.service";

export async function verifyDirectory(clientId, host, peer, admin, outsider) {
  const [member, manager, foreign] = await Promise.all(
    [peer, admin, outsider].map(clientAccess)
  );
  const contact = await directory.create(manager, {
    clientId,
    name: "Test name",
    email: "private@example.invalid",
    role: "CONTACT",
  });
  const [preview] = await directory.findByClient(member, clientId);
  assert.equal(preview.id, contact.id);
  assert.equal(preview.name, contact.name);
  assert(!("email" in preview));
  assert.equal(
    (await directory.findByClient(manager, clientId))[0].email,
    contact.email
  );
  assert.deepEqual(await directory.findByClient(foreign, clientId), []);
  const rule = await policies.create(member, {
    clientId,
    orgId: host.orgId,
    createdById: outsider,
    name: "Approval",
    description: "Flag unapproved discounts",
    ruleType: "CUSTOM",
    severity: "BLOCK",
    keywords: ["discount"],
  });
  assert.equal(rule.createdById, peer);
  assert.equal(await policies.findById(foreign, rule.id), null);
  assert.equal(
    (await policies.findActiveForClient(manager, clientId))[0].id,
    rule.id
  );
  const empty = await MeetingService.create(
    { title: "Unused", clientId },
    host.id
  );
  assert.equal(await MeetingService.delete(empty.id, host.id), true);
  const retained = await MeetingService.create(
    { title: "Retained", clientId },
    host.id
  );
  const history = await ImportantPointService.create(recordAccess(host.id), {
    clientId,
    meetingId: retained.id,
    category: "RISK",
    content: "Retain this evidence",
  });
  assert.equal(await MeetingService.delete(retained.id, host.id), false);
  assert.equal(
    (await ImportantPointService.findById(recordAccess(host.id), history.id))
      .meetingId,
    retained.id
  );
  assert.equal(
    await ImportantPointService.findById(recordAccess(peer), history.id),
    null
  );
  return async () => {
    assert.equal(await policies.findById(member, rule.id), null);
    assert.deepEqual(await directory.findByClient(member, clientId), []);
    // Rules still enforced in this organization must remain manageable if their author transfers.
    const current = await policies.findById(manager, rule.id);
    assert.equal(current?.id, rule.id);
    assert.equal(current.createdBy, null);
    assert.equal((await policies.deactivate(manager, rule.id)).isActive, false);
    assert.deepEqual(await policies.findActiveForClient(manager, clientId), []);
    console.log(
      "Verified tenant-scoped contact lookup, retained evidence and rule management after creator transfer"
    );
  };
}
