import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";

const digest = /^[0-9a-f]{64}$/u;
const identifier = /^[a-zA-Z0-9_.:-]{1,160}$/u;
const opaque = (value) => typeof value === "string" && identifier.test(value);
const token = /^larity_probe_[0-9a-f]{32}$/u;
const markers = /larity_probe_[a-f0-9]{32}/giu;
const present = (value) => typeof value === "string" && value.trim().length > 0;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const turn = (t) => [t.id, t.speakerId, t.channel, t.startMs, t.endMs];
const display = (r) => [r.id, r.turnId, r.recipient];
function addresses(values, project) {
  return hash(
    JSON.stringify(values.map((v) => JSON.stringify(project(v))).sort())
  );
}

export function checkCanaries(rooms) {
  const seen = new Set();
  const tenants = new Set();
  for (const { tenantId, canary } of rooms) {
    assert(opaque(tenantId), "Unknown workload tenant");
    tenants.add(tenantId);
    assert(
      typeof canary === "string" && token.test(canary) && !seen.has(canary),
      "Invalid or repeated room canary"
    );
    seen.add(canary);
  }
  assert(tenants.size > 1, "Missing cross-tenant exercise");
}

// The input stays in the private archive. Emit only opaque identifiers,
// observed control tokens, digests and the sampled request-to-turn mapping.
export function collectRoomIntegrity(raw) {
  const {
    session,
    tenantId,
    recordedSha256,
    turns,
    requests,
    displays,
    summary,
  } = raw;
  assert(
    opaque(session) && opaque(tenantId),
    "Missing opaque session or tenant ID"
  );
  assert(
    typeof recordedSha256 === "string" && digest.test(recordedSha256),
    "Missing playback digest"
  );
  function scan(rows) {
    const found = new Set();
    for (const row of rows) {
      assert(
        row.session === session && row.tenantId === tenantId,
        "Foreign artifact scope"
      );
      assert(present(row.text), "Missing artifact contents");
      for (const match of row.text.matchAll(markers)) {
        found.add(match[0].toLowerCase());
      }
    }
    return [...found].sort();
  }
  return {
    session,
    tenantId,
    recordedSha256,
    durable: addresses(turns, turn),
    displayed: addresses(displays, display),
    scans: {
      turns: scan(turns),
      requests: scan(requests),
      displays: scan(displays),
      summary: scan([summary]),
    },
    requests: requests.map((r) => {
      assert(present(r.providerId), "Missing provider request identifier");
      assert(
        Array.isArray(r.turnIds) && r.turnIds.length && r.turnIds.every(opaque),
        "Invalid request trigger"
      );
      return { requestSha256: hash(r.providerId), turnIds: r.turnIds };
    }),
    summarySha256: hash(summary.text),
  };
}

function checkScans(scans, canary) {
  for (const key of ["turns", "requests", "displays", "summary"]) {
    const ids = scans[key];
    assert(
      Array.isArray(ids) && ids.every((id) => id === canary),
      "Missing or foreign room canary scan"
    );
  }
  assert(
    scans.requests.includes(canary),
    "Canary missing from decision context"
  );
}

export function validateRoomIntegrity(room, seenRequests) {
  const proof = room.integrity;
  assert(
    proof && proof.session === room.session && proof.tenantId === room.tenantId,
    "Missing or foreign room integrity evidence"
  );
  assert.equal(
    proof.recordedSha256,
    room.sourceSha256,
    "Recording playback mismatch"
  );
  assert(
    typeof proof.summarySha256 === "string" && digest.test(proof.summarySha256),
    "Missing meeting summary"
  );
  const turns = room.samples.flatMap((s) => s.turns);
  const displays = room.samples.flatMap((s) => s.renders);
  assert.equal(
    proof.durable,
    addresses(turns, turn),
    "Missing or changed durable turns"
  );
  assert.equal(
    proof.displayed,
    addresses(displays, display),
    "Display scan differs from observations"
  );
  checkScans(proof.scans, room.canary);
  const ids = new Set(
    turns.filter((t) => t.state !== "filtered").map((t) => t.id)
  );
  assert(
    Array.isArray(proof.requests) && proof.requests.length,
    "Missing provider inference"
  );
  const missing = new Set(ids);
  for (const { requestSha256, turnIds } of proof.requests) {
    assert(
      typeof requestSha256 === "string" &&
        digest.test(requestSha256) &&
        !seenRequests.has(requestSha256),
      "Missing or repeated provider request"
    );
    assert(
      Array.isArray(turnIds) &&
        turnIds.length &&
        new Set(turnIds).size === turnIds.length &&
        turnIds.every((id) => ids.has(id)),
      "Unknown provider trigger"
    );
    for (const id of turnIds) {
      missing.delete(id);
    }
    seenRequests.add(requestSha256);
  }
  assert(!missing.size, "Unverified decision in sampled workload");
}

export async function scanPlayback(raw, chunks) {
  const playback = createHash("sha256");
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.length;
    playback.update(chunk);
  }
  assert(bytes > 0, "Empty recording");
  return collectRoomIntegrity({
    ...raw,
    recordedSha256: playback.digest("hex"),
  });
}
if (import.meta.main) {
  try {
    assert(process.argv.length === 4);
    const capture = JSON.parse(readFileSync(process.argv[2], "utf8"));
    console.log(
      JSON.stringify(
        await scanPlayback(capture, createReadStream(process.argv[3]))
      )
    );
  } catch {
    console.error(
      "Cannot verify private capture. Supply a scoped observation JSON file and restored canonical recording."
    );
    process.exitCode = 1;
  }
}
