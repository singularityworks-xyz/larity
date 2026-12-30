import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { subscribeLocalEvents } from "@larity/stt/local-events";
import { getMetricsSnapshot } from "@larity/stt/metrics";
import { pinReplay } from "@larity/stt/replay";
import { sleep } from "bun";
import { UtteranceFinalizer } from "../../../packages/meeting-mode/src/transcript/utterances/finalizer";
import { streamingOptions } from "../../../packages/stt/src/deepgram/streaming/connect-policy";
import { DeepgramConnection } from "../../../packages/stt/src/deepgram/streaming/connection";
import {
  amountDigest,
  amountScripts,
  digest,
  fixture,
  score,
} from "./commercial-replay.js";
import { costEstimate } from "./usage.js";

const session = "synthetic-commercial";
function merger(turns, now, draining, credited) {
  const f = new UtteranceFinalizer(
    { publish: async () => 1, hset: async () => 0 },
    {
      adaptive: true,
      prefetchEmbedding: false,
      dependencies: {
        embedder: { embed: async () => [] },
        topicManager: {
          applyTier2TopicDelta: () => Promise.resolve(),
          assignTopic: async () => "test",
          getTopics: () => [],
          closeSession: () => Promise.resolve(),
        },
      },
    }
  );
  f.onUtterancePublished((t) => {
    turns.push({
      at: now(),
      credited: credited.delete(t.utteranceId),
      text: t.text,
      drained: draining(),
      start: t.startOffset * 1000,
      end: (t.startOffset + t.duration) * 1000,
    });
    return Promise.resolve();
  });
  return f;
}

async function stream(conn, pcm, labels, now) {
  let maxLagMs = 0;
  const n = pcm.length / 1024;
  for (let i = 0; i < n; i++) {
    const until = (i + 1) * 32;
    await sleep(Math.max(0, until - now()));
    assert(conn.connected, "speech connection interrupted");
    const at = now();
    maxLagMs = Math.max(maxLagMs, at - until);
    for (const l of labels) {
      if (l.end > until - 32 && l.end <= until) {
        l.sent = at + l.end - until;
      }
    }
    conn.sendAudio(pcm.subarray(i * 1024, (i + 1) * 1024), i);
  }
  await sleep(300);
  return maxLagMs;
}

async function run(arm, amounts) {
  const {
    pcm,
    labels,
    digest: actual,
  } = fixture(amounts ? amountScripts : undefined);
  assert.equal(actual, amounts ? amountDigest : digest);
  const options = streamingOptions(0);
  assert.equal(options.language, "en");
  assert.equal(options.endpointing, "200");
  assert.equal(options.no_delay, "true");
  assert.equal(options.diarize, "true");
  assert(process.env.DEEPGRAM_API_KEY, "missing speech credentials");
  const commercialCues = amounts || arm === "commercial";
  const credited = new Set();
  const cues = new Set();
  pinReplay(session, {
    mark(point) {
      if (point.stage === "merger_release" && point.silenceCredit) {
        credited.add(point.uid);
      }
      if (point.stage === "flush" && point.cueFlush && point.ch === 0) {
        cues.add(point.endSample);
      }
    },
    commercialCues,
    paired: false,
    evidence: false,
    dualUrgent: false,
  });
  const conn = new DeepgramConnection(session, 0, false);
  const finals = [],
    turns = [];
  let origin = 0,
    partials = [],
    errors = 0;
  const now = () => Math.round(performance.now() - origin);
  let drained = false;
  const f = merger(turns, now, () => drained, credited);
  const off = subscribeLocalEvents(async (_channel, msg, evidence) => {
    const t = JSON.parse(msg);
    assert.equal(t.sessionId, session);
    const observation = {
      voice: t.diarizationIndex,
      channel: t.channel,
      at: now(),
      start: t.start * 1000,
      end: (t.start + t.duration) * 1000,
      text: t.transcript,
    };
    if (t.isFinal) {
      finals.push({
        ...observation,
        cueFlush: cues.delete(Math.round((t.start + t.duration) * 16_000)),
        resumed: evidence?.resumedPromise === true,
      });
    } else {
      partials.push(observation);
    }
    try {
      // Both amount arms have identical endpointing. Withhold only
      // the revocable timer hint in the control arm.
      if (amounts && arm === "control" && evidence?.silence) {
        const { silence: _silence, ...rest } = evidence;
        await f.process(t, rest.parts.length ? rest : undefined);
      } else {
        await f.process(t, evidence);
      }
    } catch {
      errors++;
    }
  });
  let maxLagMs;
  try {
    conn.preconnect();
    for (let i = 0; i < 200 && !conn.connected; i++) {
      await sleep(50);
    }
    assert(conn.connected, "speech connection unavailable");
    conn.setAudioStreamStart(Date.now());
    origin = performance.now();
    maxLagMs = await stream(conn, pcm, labels, now);
  } finally {
    drained = true;
    await conn.close();
    off();
    await f.closeSession(session);
  }
  const { counters } = getMetricsSnapshot();
  assert.equal(cues.size, 0);
  assert.equal(credited.size, 0);
  assert.equal(
    finals.filter((t) => t.cueFlush).length,
    counters["stt.cue_buffered_final_total"] ?? 0
  );
  assert.equal(
    finals.filter((t) => t.resumed).length,
    counters["stt.commercial_resumed_total"] ?? 0
  );
  const seconds = pcm.length / 32_000;
  const estimatedUsd =
    costEstimate({ seconds, language: "en", counters: {} }).transcriptionUsd /
    2;
  return {
    releaseEvidence: false,
    arm,
    digest: actual,
    revision: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    seconds,
    estimatedUsd,
    options,
    partials: partials.length,
    errors,
    maxLagMs,
    counters,
    ...score(labels, finals, turns, partials),
  };
}

if (import.meta.main) {
  const [flag, arm, profile] = process.argv.slice(2);
  assert(
    process.argv.length === 4 ||
      (process.argv.length === 5 && profile === "--amounts")
  );
  assert(flag === "--live" && ["control", "commercial"].includes(arm));
  console.log(
    `COMMERCIAL_REPORT ${JSON.stringify(await run(arm, profile === "--amounts"))}`
  );
}
