import { expect, test } from "bun:test";
import { syntheticStages } from "./admission-fixture";
import { redactLoadStages, validateLoadStages } from "./load-stages";

function check(stages, seen = new Set()) {
  validateLoadStages(stages, 60_000, 3_660_000, seen);
}

test("load observations remove provider identifiers and require distinct successful inference inside each common interval", () => {
  const raw = syntheticStages();
  raw[0].rooms[0].context = "private context";
  const stages = redactLoadStages(raw);
  expect(JSON.stringify(stages)).not.toContain("private");
  expect(JSON.stringify(stages)).not.toContain("fixture");
  check(stages);
  expect(() =>
    check(stages, new Set([stages[0].rooms[0].requestSha256]))
  ).toThrow("receipt");
  for (const change of [
    (s) => s.splice(1, 1),
    (s) => s.reverse(),
    (s) => {
      s[5].rooms[0].state = "timeout";
    },
    (s) => {
      s[1].rooms[0].submittedMs = 1;
    },
    (s) => s[3].rooms.pop(),
    (s) => {
      s[1].rooms[1].startMs += 2000;
    },
    (s) => {
      s[2].rooms[1].session = s[2].rooms[0].session;
    },
    (s) => {
      s[4].rooms[1].requestSha256 = s[2].rooms[0].requestSha256;
    },
    (s) => s[4].rooms.pop(),
    (s) => {
      s[5].leaks = 1;
    },
    (s) => {
      s[5].unresolved = 1;
    },
    (s) => {
      s[4].unaccounted = 1;
    },
    (s) => {
      s[4].duplicates = 1;
    },
    (s) => {
      s[5].rooms.pop();
    },
    (s) => {
      s[0].rooms[0].endMs = 30_000;
    },
    (s) => {
      for (const r of s[3].rooms) {
        r.endMs += 1;
      }
    },
    (s) => {
      for (const r of s[4].rooms) {
        r.startMs -= 1;
      }
    },
  ]) {
    const broken = structuredClone(stages);
    change(broken);
    expect(() => check(broken)).toThrow();
  }
});

test("a capped cluster must reject excess demand explicitly while the target remains active", () => {
  const stages = redactLoadStages(syntheticStages());
  const overload = stages[4];
  const extra = overload.rooms.pop();
  const denied = {
    session: extra.session,
    reason: "capacity",
    atMs: extra.completedMs,
  };
  overload.denied.push(denied);
  check(stages);
  for (const patch of [
    { session: overload.rooms[0].session },
    { reason: "timeout" },
    { atMs: extra.endMs },
  ]) {
    overload.denied[0] = { ...denied, ...patch };
    expect(() => check(stages)).toThrow();
  }
});
