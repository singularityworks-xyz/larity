import { afterEach, expect, test } from "bun:test";
import { subscribeLocalEvents } from "@larity/stt/local-events";
import {
  acceptsInput,
  pauseParticipants,
} from "../events/redis/participant-access";
import {
  addConnection,
  __test_only_reset as resetSessions,
} from "../sessions/session";
import { onMessage } from "./on-message";
import type { RealtimeSocket } from "./types";

afterEach(resetSessions);
function connect(role: "host" | "participant" = "host") {
  const ws: RealtimeSocket = {
    close: () => undefined,
    send: () => undefined,
    data: {
      connectedAt: 1,
      lastFrameTs: 1,
      sessionId: "room",
      userId: "joined",
      orgId: "trusted",
      role,
      name: "Host",
    },
  };
  addConnection("room", ws);
  return ws;
}
const change = {
  type: "participant_role_change",
  speakerId: "spk_1002",
  role: "TEAM",
  actorId: "forged",
  orgId: "forged",
};
test("audio may continue during host checks but role controls require an active unpaused host", () => {
  const events: unknown[] = [];
  const stop = subscribeLocalEvents((channel, raw) => {
    events.push({ channel, ...JSON.parse(raw) });
  });
  try {
    const old = connect();
    old.data.membershipCheck = Symbol("checking");
    expect(acceptsInput(old.data)).toBe(true);
    onMessage(old, change);
    onMessage(old, JSON.stringify(change));
    pauseParticipants();
    expect(acceptsInput(old.data)).toBe(true);
    onMessage(old, change);
    old.data.membershipCheck = undefined;
    const participant = connect("participant");
    onMessage(old, change);
    onMessage(participant, change);
    expect(events).toEqual([]);
    const host = connect();
    onMessage(host, { ...change, role: "HOST" });
    onMessage(host, JSON.stringify(change));
    expect(events).toEqual([
      {
        channel: "meeting.role.room",
        speakerId: "spk_1002",
        role: "TEAM",
        actorId: "joined",
        orgId: "trusted",
      },
    ]);
  } finally {
    stop();
  }
});
