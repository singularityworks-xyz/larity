import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const digest = /^[0-9a-f]{64}$/u;
const id = /^[a-zA-Z0-9_.:-]{1,160}$/u;
const time = (ms) => Number.isSafeInteger(ms) && ms >= 0;

// Each probe is a server-side observation for a distinct meeting. The
// common interval excludes staggered setup and drain time.
function verifyStage(stage, count, seen) {
  const { rooms, denied, unaccounted, unresolved, leaks, duplicates } = stage;
  assert(
    Array.isArray(rooms) && rooms.length >= count,
    "Insufficient concurrent probes"
  );
  assert.equal(
    new Set(rooms.map((r) => r.session)).size,
    rooms.length,
    "Repeated stage session"
  );
  for (const n of [unaccounted, unresolved, leaks, duplicates]) {
    assert.equal(n, 0, "Unclean load stage");
  }
  const start = Math.max(...rooms.map((r) => r.startMs));
  const end = Math.min(...rooms.map((r) => r.endMs));
  for (const r of rooms) {
    assert(typeof r.session === "string" && id.test(r.session));
    assert(
      time(r.startMs) &&
        time(r.endMs) &&
        time(r.submittedMs) &&
        time(r.completedMs) &&
        start <= r.submittedMs &&
        r.submittedMs <= r.completedMs &&
        r.state === "complete" &&
        r.completedMs < end,
      "Inference outside concurrent stage"
    );
    assert(
      typeof r.requestSha256 === "string" &&
        digest.test(r.requestSha256) &&
        !seen.has(r.requestSha256),
      "Repeated or missing load receipt"
    );
    seen.add(r.requestSha256);
  }
  assert(Array.isArray(denied));
  if (stage.phase === "overload") {
    assert(rooms.length + denied.length > count, "No above-target demand");
    const ids = new Set(rooms.map((r) => r.session));
    for (const rejection of denied) {
      assert(
        typeof rejection.session === "string" &&
          id.test(rejection.session) &&
          !ids.has(rejection.session),
        "Repeated admission attempt"
      );
      ids.add(rejection.session);
      assert(
        rejection.reason === "capacity" &&
          time(rejection.atMs) &&
          start <= rejection.atMs &&
          rejection.atMs < end,
        "Invalid overload refusal"
      );
    }
  } else {
    assert.equal(rooms.length, count, "Wrong ramp or recovery capacity");
    assert.equal(denied.length, 0, "Unexpected admission refusal");
  }
  return { start, end };
}

export function validateLoadStages(stages, targetStart, targetEnd, seen) {
  assert(
    Array.isArray(stages) && stages.length === 6,
    "Missing provider load stages"
  );
  let previous = 0;
  for (const [i, count] of [1, 10, 25, 50, 100, 100].entries()) {
    const stage = stages[i];
    assert.equal(
      stage.phase,
      ["ramp", "ramp", "ramp", "ramp", "overload", "recovery"][i]
    );
    if (i === 4) {
      assert(previous <= targetStart, "Ramp overlaps target hour");
      previous = targetEnd;
    }
    const { start, end } = verifyStage(stage, count, seen);
    assert(start >= previous, "Out-of-order load stages");
    previous = end;
  }
}

export function redactLoadStages(stages) {
  return stages.map(
    ({ phase, rooms, denied, unaccounted, unresolved, leaks, duplicates }) => ({
      phase,
      unaccounted,
      unresolved,
      leaks,
      duplicates,
      denied: denied.map(({ session, atMs, reason }) => ({
        session,
        atMs,
        reason,
      })),
      rooms: rooms.map(
        ({
          session,
          startMs,
          endMs,
          submittedMs,
          completedMs,
          state,
          providerId,
        }) => {
          assert(
            typeof providerId === "string" && providerId.trim(),
            "Missing provider receipt"
          );
          return {
            session,
            startMs,
            endMs,
            submittedMs,
            completedMs,
            state,
            requestSha256: createHash("sha256")
              .update(providerId)
              .digest("hex"),
          };
        }
      ),
    })
  );
}
if (import.meta.main) {
  try {
    const { stages, targetStart, targetEnd } = JSON.parse(
      readFileSync(process.argv[2], "utf8")
    );
    const result = redactLoadStages(stages);
    assert(
      time(targetStart) &&
        time(targetEnd) &&
        targetEnd - targetStart >= 3_600_000
    );
    validateLoadStages(result, targetStart, targetEnd, new Set());
    console.log(JSON.stringify(result));
  } catch {
    console.error(
      "Cannot verify private load stages. Check concurrent probes, receipts and timing."
    );
    process.exitCode = 1;
  }
}
