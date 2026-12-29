import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { reviewedPcm } from "./speech-fixture.js";

function loadLabels(file, digest) {
  const raw = readFileSync(
    new URL(`../../../.audit/alerts/${file}`, import.meta.url)
  );
  assert.equal(
    createHash("sha256").update(raw).digest("hex"),
    digest,
    "Frozen labels changed"
  );
  return JSON.parse(raw);
}

const sales = loadLabels(
  "client-sales-blind.json",
  "2b7fab8f187827763c4d0e780c37b693befdac8860a92f366a6a9b9737fae79f"
);
const { meetings } = loadLabels(
  "five-meetings-blind.json",
  "df491474b45b6b6ef268492e738f296a0e219cc17d3d05475f5cb76140c4ee9e"
);
export const frozenMeetings = {
  ...meetings,
  sales: {
    source: new URL(sales.source).searchParams.get("v"),
    digest: sales.sha256,
    seconds: sales.sourceSeconds[1],
    mute: sales.mutedSeconds,
    remote: sales.clientSeconds,
  },
};

export function frozenMeeting(id) {
  assert(Object.hasOwn(frozenMeetings, id), "Unknown frozen meeting");
  return frozenMeetings[id];
}

if (import.meta.main) {
  const [id, path] = process.argv.slice(2);
  const map = frozenMeeting(id);
  const clip = reviewedPcm(readFileSync(path), map.digest, map);
  console.log(
    JSON.stringify({
      id,
      digest: map.digest,
      frames: clip.channels.length,
      channels: [...new Set(clip.channels)],
    })
  );
}
