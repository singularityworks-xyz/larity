import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { publishLocalEvent } from "@larity/stt/local-events";
import { SpeakerManager } from "../transcript/speakers/manager";
import type { UtteranceFinalizer } from "../transcript/utterances/finalizer";
import { startSubscriber, stopSubscriber } from "./subscriber";

const mappings = await import("../transcript/speakers/mappings");
const actor = { actorId: "host", orgId: "org" };
const event = { ...actor, speakerId: "spk_1001", role: "TEAM" };
function send(payload: unknown = event, channel = "meeting.role.room") {
  return publishLocalEvent(channel, JSON.stringify(payload));
}

async function fixture(hydrate = true) {
  const manager = new SpeakerManager();
  const id = manager.getIdentifier("room");
  const existing = mappings.readSpeakerMappings({ 1001: "contact" }, [
    { id: "contact", name: "Contact Name" },
  ]);
  const relabel = mock(() => Promise.resolve());
  const save = spyOn(mappings, "saveRole").mockResolvedValue(false);
  const restore = spyOn(mappings, "currentMappings");
  if (hydrate) {
    restore.mockResolvedValue(existing);
  } else {
    restore.mockRejectedValue(new Error("lookup failed"));
  }
  startSubscriber(
    { processRetroactiveRoleChange: relabel } as unknown as UtteranceFinalizer,
    manager,
    {} as never
  );
  await publishLocalEvent(
    "realtime.participant.join",
    JSON.stringify({
      sessionId: "room",
      userId: "host",
      role: "host",
      name: "Host",
    })
  );
  return { manager, id, save, relabel };
}

afterEach(() => {
  stopSubscriber();
  mock.restore();
});

test("malformed, actorless, stale-room and ambiguous role controls cannot reach storage", async () => {
  const { manager, id, save, relabel } = await fixture();
  for (const invalid of [
    { speakerId: "spk_1001", role: "TEAM" },
    { ...event, actorId: "" },
    { ...event, orgId: null },
    { ...event, role: "OWNER" },
    { ...event, speakerId: "spk_1999" },
  ]) {
    await send(invalid);
  }
  await send(event, "meeting.role.room.more");
  await send(event, "meeting.role.missing");
  expect(manager.getIdentifierIfExists("missing")).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
  expect(relabel).not.toHaveBeenCalled();
  expect(id.getSpeakerMapping(1001)?.clientMemberId).toBe("contact");
});

test("a failed initial restore cannot overwrite the durable role with an unverified voice", async () => {
  const { id, save, relabel } = await fixture(false);
  await send();
  expect(id.getSpeakerMapping(1001)).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
  expect(relabel).not.toHaveBeenCalled();
});

test("denied or failed host writes leave the contact and live transcript untouched", async () => {
  const { id, save, relabel } = await fixture();
  await send();
  save.mockRejectedValueOnce(new Error("database unavailable"));
  await send();
  expect(save).toHaveBeenCalledTimes(2);
  expect(relabel).not.toHaveBeenCalled();
  expect(id.getSpeakerMapping(1001)?.clientMemberId).toBe("contact");
  expect(id.identifySpeakerForFinal(1001, 100).name).toBe("Contact Name");
});

test("only a committed update can change the live voice or the transcript", async () => {
  const { id, save, relabel } = await fixture();
  const started = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<boolean>();
  save.mockImplementationOnce(() => {
    started.resolve();
    return allow.promise;
  });
  const pending = send();
  await started.promise;
  expect(save).toHaveBeenCalledWith("room", expect.any(Array), actor);
  expect(relabel).not.toHaveBeenCalled();
  expect(id.getSpeakerMapping(1001)?.clientMemberId).toBe("contact");
  allow.resolve(true);
  await pending;
  expect(id.getSpeakerMapping(1001)?.clientMemberId).toBeUndefined();
  expect(id.identifySpeakerForFinal(1001, 100).type).toBe("TEAM");
  expect(relabel).toHaveBeenCalledTimes(1);
});

test("a late result cannot relabel a replaced session", async () => {
  const { manager, id, save, relabel } = await fixture();
  save.mockImplementationOnce(() => {
    manager.removeSession("room");
    manager.getIdentifier("room");
    return Promise.resolve(true);
  });
  await send();
  expect(id.getSpeakerMapping(1001)?.clientMemberId).toBe("contact");
  expect(
    manager.getIdentifierIfExists("room")?.getSpeakerMapping(1001)
  ).toBeUndefined();
  expect(relabel).not.toHaveBeenCalled();
});

test("rapid controls commit in arrival order without applying an earlier role over a later one", async () => {
  const { id, save, relabel } = await fixture();
  const started = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<boolean>();
  save.mockImplementationOnce(() => {
    started.resolve();
    return allow.promise;
  });
  save.mockResolvedValueOnce(true);
  const first = send();
  await started.promise;
  const second = send({ ...event, role: "EXTERNAL" });
  await Promise.resolve();
  expect(save).toHaveBeenCalledTimes(1);
  allow.resolve(true);
  await Promise.all([first, second]);
  expect(save).toHaveBeenCalledTimes(2);
  expect(relabel).toHaveBeenCalledTimes(2);
  expect(id.getSpeakerMapping(1001)?.clientMemberId).toBeUndefined();
  expect(id.identifySpeakerForFinal(1001, 100).type).toBe("EXTERNAL");
});
