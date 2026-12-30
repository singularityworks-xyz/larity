import { expect, test } from "bun:test";
import { collectRoomIntegrity, validateRoomIntegrity } from "./load-integrity";

const marker = `larity_probe_${"a".repeat(32)}`;
const foreign = `larity_probe_${"b".repeat(32)}`;
function capture() {
  const turn = {
    id: "t",
    speakerId: "speaker",
    channel: 0,
    startMs: 500,
    endMs: 950,
    state: "complete",
  };
  const display = { id: "risk", recipient: "speaker", turnId: "t" };
  const session = "alpha";
  const tenantId = "team";
  const sourceSha256 = "a".repeat(64);
  const room = {
    session,
    tenantId,
    canary: marker,
    sourceSha256,
    samples: [{ turns: [turn], renders: [display] }],
  };
  const scoped = { session, tenantId };
  const raw = {
    ...scoped,
    recordedSha256: sourceSha256,
    turns: [{ ...scoped, ...turn, text: "private speech" }],
    requests: [
      {
        ...scoped,
        providerId: "private-id",
        turnIds: ["t"],
        text: `private data ${marker}`,
      },
    ],
    displays: [{ ...scoped, ...display, text: "private warning" }],
    summary: { ...scoped, text: "private summary" },
  };
  return { room, raw };
}

test("redact raw work while binding the actual storage, request and display observations to the room", () => {
  const { room, raw } = capture();
  room.integrity = collectRoomIntegrity(raw);
  expect(JSON.stringify(room.integrity)).not.toContain("private");
  validateRoomIntegrity(room, new Set());
  const seen = new Set();
  validateRoomIntegrity(room, seen);
  expect(() => validateRoomIntegrity(room, seen)).toThrow("provider");
  room.samples[0].turns[0].speakerId = "other";
  expect(() => validateRoomIntegrity(room, new Set())).toThrow("durable");
});

test("detect foreign meeting material in every output including a valid local alert and a final summary", () => {
  for (const key of ["turns", "requests", "displays", "summary"]) {
    for (const patch of [
      { session: "other" },
      { tenantId: "other" },
      { text: `private ${marker} ${foreign.toUpperCase()}` },
    ]) {
      const { room, raw } = capture();
      Object.assign(key === "summary" ? raw.summary : raw[key][0], patch);
      expect(() => {
        room.integrity = collectRoomIntegrity(raw);
        validateRoomIntegrity(room, new Set());
      }).toThrow();
    }
  }
});

test("missing controls, unpersisted triggers and incomplete scans block approval", () => {
  for (const mutate of [
    (r) => {
      r.recordedSha256 = "f".repeat(64);
    },
    (r) => {
      r.requests[0].text = "no control";
    },
    (r) => {
      r.requests[0].turnIds = ["unknown"];
    },
    (r) => {
      r.requests = [];
    },
    (r) => {
      r.turns = [];
    },
    (r) => {
      r.displays = [];
    },
    (r) => {
      r.summary.text = "";
    },
    (r) => {
      r.displays[0].recipient = "uncleared";
    },
  ]) {
    const { room, raw } = capture();
    mutate(raw);
    expect(() => {
      room.integrity = collectRoomIntegrity(raw);
      validateRoomIntegrity(room, new Set());
    }).toThrow();
  }
});

test("reject malformed identifiers before writing a redacted observation", () => {
  for (const change of [
    (r) => {
      r.requests[0].turnIds = [{ text: "private" }];
    },
    (r) => {
      r.requests[0].turnIds = ["confidential information"];
    },
    (r) => {
      r.recordedSha256 = "private";
    },
  ]) {
    const { raw } = capture();
    change(raw);
    expect(() => collectRoomIntegrity(raw)).toThrow();
  }
});

test("workload binds the tenant and the control before running", async () => {
  const { workloadDigest } = await import("./workload");
  const { simulatedProofForTests } = await import("./admission-fixture");
  const rooms = simulatedProofForTests().languages.en.rooms;
  const before = workloadDigest(rooms);
  rooms[0].tenantId = "changed";
  expect(workloadDigest(rooms)).not.toBe(before);
  rooms[0].tenantId = rooms[10].tenantId;
  expect(workloadDigest(rooms)).toBe(before);
  rooms[0].canary = foreign;
  expect(workloadDigest(rooms)).not.toBe(before);
  rooms[1].canary = foreign;
  expect(() => workloadDigest(rooms)).toThrow("canary");
  rooms[1].canary = marker;
  for (const room of rooms) {
    room.tenantId = "single";
  }
  expect(() => workloadDigest(rooms)).toThrow("cross-tenant");
});

test("recording digest comes from restored bytes even if the capture already claims a match", async () => {
  const { scanPlayback } = await import("./load-integrity");
  const { raw, room } = capture();
  const bytes = Buffer.from("abc");
  room.integrity = await scanPlayback(raw, [
    bytes.subarray(0, 1),
    bytes.subarray(1),
  ]);
  expect(room.integrity.recordedSha256).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
  expect(() => validateRoomIntegrity(room, new Set())).toThrow("playback");
  await expect(scanPlayback(raw, [])).rejects.toThrow("Empty");
});

test("provider coverage includes every sampled decision, with batches, retries and filtering", () => {
  const { room, raw } = capture();
  const late = { ...room.samples[0].turns[0], id: "late", state: "recovered" };
  const filtered = { ...late, id: "filler", state: "filtered" };
  room.samples[0].turns.push(late, filtered);
  raw.turns.push(
    { ...raw.turns[0], ...late },
    { ...raw.turns[0], ...filtered }
  );
  room.integrity = collectRoomIntegrity(raw);
  expect(() => validateRoomIntegrity(room, new Set())).toThrow(
    "Unverified decision"
  );
  raw.requests[0].turnIds.push("late");
  raw.requests.push({
    ...raw.requests[0],
    providerId: "retry",
    turnIds: ["late"],
  });
  room.integrity = collectRoomIntegrity(raw);
  validateRoomIntegrity(room, new Set());
  room.integrity.requests[0].turnIds.push("t");
  expect(() => validateRoomIntegrity(room, new Set())).toThrow("trigger");
});
