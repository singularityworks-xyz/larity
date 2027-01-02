import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encodeAudio } from "@larity/contracts/audio";
import { prisma } from "@larity/db";
import { connectRedis, redis } from "@larity/db/redis";
import { getMetricsSnapshot as sttMetrics } from "@larity/stt";
import { subscribeLocalEvents } from "@larity/stt/local-events";
import { sleep } from "bun";
import { getMetricsSnapshot, startMeetingModeService } from "meeting-mode";
import { meetingSessionService } from "../../../apps/control/src/features/meetings/sessions/meeting-session.service";
import {
  closeRecording,
  transcriptLease,
} from "../../../apps/realtime/src/audio/registry";
import { handleSttChannel } from "../../../apps/realtime/src/events/redis/stt-forwarding";
import {
  startSubscriber,
  subscribeSession,
} from "../../../apps/realtime/src/events/redis/subscriber";
import { startServer } from "../../../apps/realtime/src/server";
import { getConnection } from "../../../apps/realtime/src/sessions/session";
import { openRenderer } from "./browser";
import { speechDisplayReference } from "./display.js";
import { rules } from "./english";
import {
  decodeFixture,
  fixtureDigest,
  reviewedPcm,
  sourceClip,
} from "./speech-fixture";

const env = process.env;
const hasDigit = /[0-9]/u;
assert.equal(env.LARITY_RELEASE, "fixture");
assert.equal(env.LIVE_AI_PROVIDER, "meta");
assert.equal(env.REALTIME_PORT, "0");
assert.equal(env.SPECULATIVE_ENABLED, "false");
assert(["grouped", "baseline"].includes(env.LIVE_ALERT_MODE));
for (const key of ["DATABASE_URL", "REDIS_URL", "S3_ENDPOINT"]) {
  assert.equal(new URL(env[key]).hostname, "127.0.0.1");
}
assert.equal(new URL(env.DATABASE_URL).password, "fixture");
const subjects = process.argv[2] === "--commercial-subjects";
const amounts = subjects || process.argv[2] === "--commercial-amounts";
const experiments = (env.REPLAY_EXPERIMENTS ?? "").split(",").filter(Boolean);
assert(
  experiments.every(
    (x) =>
      ["evidence", "paired", "dual", "commercial"].includes(x) ||
      (amounts && x === "hold-amount")
  ),
  "Unknown replay experiment"
);
const profile = experiments.length
  ? {
      ...(amounts ? { holdAmount: experiments.includes("hold-amount") } : {}),
      paired: experiments.includes("paired"),
      evidence:
        experiments.includes("paired") || experiments.includes("evidence"),
      dualUrgent: experiments.includes("dual"),
      commercialCues: experiments.includes("commercial"),
    }
  : undefined;
const local = env.REPLAY_MINILM_DIR;
for (const key of [
  "DEEPGRAM_API_KEY",
  "META_API_KEY",
  ...(local ? [] : ["GEMINI_API_KEY"]),
]) {
  assert(env[key], `Missing ${key}`);
}
const meeting = process.argv[3] === "--meeting";
const outage = env.REPLAY_EMBEDDING_OUTAGE === "1";
assert(["0", "1", undefined].includes(env.REPLAY_EMBEDDING_OUTAGE));
const channel = meeting ? 1 : 0;
const frozen = env.REPLAY_FROZEN_MEETING;
let map;
if (frozen !== undefined) {
  assert(meeting && env.LIVE_ALERT_MODE === "grouped" && !env.REPLAY_NAMES);
  const { frozenMeeting } = await import("./frozen-meetings.js");
  map = frozenMeeting(frozen);
}
async function speechInput() {
  const refusalFirst = process.argv[2] === "--commercial-refusal-first";
  if (amounts || refusalFirst || process.argv[2] === "--commercial-desktop") {
    assert(
      !meeting &&
        profile?.paired &&
        env.DEEPGRAM_STREAM_LANGUAGE === "en" &&
        env.LIVE_ALERT_MODE === "grouped"
    );
    const { commercialSchedule, amountSchedule } = await import(
      "./commercial-profile.js"
    );
    if (amounts) {
      assert(profile.commercialCues);
      return amountSchedule(subjects);
    }
    return commercialSchedule(refusalFirst);
  }
  if (meeting) {
    return {
      clips: [reviewedPcm(readFileSync(process.argv[2]), process.argv[4], map)],
      profile: "reviewed-meeting",
      digest: process.argv[4],
      policies: [],
    };
  }
  return {
    clips: decodeFixture(readFileSync(process.argv[2], "utf8")),
    profile: "deepgram-ember",
    digest: fixtureDigest,
    policies: rules,
  };
}
const input = await speechInput();
const { clips, policies } = input;
const report = {
  mode: env.LIVE_ALERT_MODE,
  experiments: profile,
  wordEvidence: profile?.evidence ? [] : undefined,
  revision: env.REPLAY_REFERENCE,
  profile: input.profile,
  embeddingMode: outage ? "outage" : "provider",
  failedEmbeddings: 0,
  channel: map ? undefined : channel,
  frozenMeeting: frozen,
  digest: input.digest,
  language: env.DEEPGRAM_STREAM_LANGUAGE || "multi",
  cueEndpoints: env.DEEPGRAM_CUE_ENDPOINTS === "true",
  reference: speechDisplayReference,
  acks: [0, 0],
  stt: [],
  traces: [],
  events: [],
  faults: [],
  cases: [],
};
let mini;
let replayEmbedder;
if (local) {
  assert(meeting && !outage && env.LIVE_ALERT_MODE === "grouped");
  const { startMiniLM } = await import("./minilm.js");
  const { GoogleGenAIEmbedder } = await import(
    "../../../packages/meeting-mode/src/topic/embedder"
  );
  mini = await startMiniLM(local);
  report.embeddingMode = "minilm";
  // Keep the standard deadline, counters and failure path for both callers.
  replayEmbedder = new GoogleGenAIEmbedder(mini.request);
}
if (outage) {
  // This process exercises only local fixtures. Inject the same failure
  // in the pinned reference and candidate before either service starts.
  assert.equal(env.NODE_ENV, "test");
  const { GoogleGenAIEmbedder } = await import(
    "../../../packages/meeting-mode/src/topic/embedder"
  );
  GoogleGenAIEmbedder.prototype.embed = () => {
    report.failedEmbeddings++;
    return Promise.reject(new Error("Simulated embedding outage"));
  };
}
let origin = performance.now();
const now = () => Math.round(performance.now() - origin);
let browser, server, probe, names;
const sockets = new Map();
const participants = new Map();
const ruleIds = new Map();

async function setupNames(clientId) {
  assert(meeting && env.LIVE_ALERT_MODE === "grouped");
  const fixture = JSON.parse(readFileSync(env.REPLAY_NAMES, "utf8"));
  assert.equal(fixture.digest, report.digest);
  assert(Array.isArray(fixture.members) && fixture.members.length <= 100);
  assert(Array.isArray(fixture.expected));
  const { trackNames } = await import("./speech-names");
  const { MeetingService } = await import(
    "../../../apps/control/src/features/meetings/meeting.service"
  );
  const roster = await Promise.all(
    fixture.members.map((name) =>
      prisma.clientMember.create({
        data: { clientId, name },
        select: { id: true, name: true },
      })
    )
  );
  return trackNames({
    roster,
    expected: fixture.expected,
    viewers: participants,
    confirm: (...args) => MeetingService.confirmSpeakerMapping(...args),
  });
}

async function setup() {
  const audit = profile?.evidence
    ? await import("./amount-audit.js")
    : undefined;
  await connectRedis();
  await startSubscriber();
  // The pinned reference predates client receipts and uses its Redis publisher.
  const transport =
    env.LIVE_ALERT_MODE === "grouped"
      ? (
          await import(
            "../../../apps/realtime/src/events/redis/meeting-forwarding"
          )
        ).publishGroupedAlert
      : undefined;
  startMeetingModeService(transcriptLease, transport, replayEmbedder);
  subscribeLocalEvents((channel, message, evidence) => {
    if (report.wordEvidence && channel.startsWith("meeting.stt.final.")) {
      const final = JSON.parse(message);
      const { channel: track, start, duration } = final;
      const words = evidence?.parts.flatMap((part) => part.words) ?? [];
      report.wordEvidence.push({
        amountEvidence: audit?.finalAmountEvidence(final, evidence),
        track,
        start,
        duration,
        complete: evidence?.complete ?? false,
        words: words.length,
        firstSample: words[0]?.startSample,
        lastSample: words.at(-1)?.endSample,
        changedNumeric: words.filter(
          (w) => w.formatted !== w.raw && hasDigit.test(w.formatted)
        ).length,
      });
    }
    if (channel.startsWith("meeting.stt.")) {
      handleSttChannel(channel, message);
    }
  });
  server = await startServer();
  const org = await prisma.org.create({
    data: { slug: crypto.randomUUID(), name: "Isolated verification" },
  });
  const client = await prisma.client.create({
    data: { orgId: org.id, name: "Verification", slug: "project" },
  });
  for (const label of ["speaker", "teammate"]) {
    const id = crypto.randomUUID();
    await prisma.user.create({
      data: { orgId: org.id, name: label, id, email: `${id}@example.invalid` },
    });
    participants.set(label, id);
  }
  if (env.REPLAY_NAMES) {
    names = await setupNames(client.id);
  }
  for (const {
    name,
    description,
    severity,
    id,
    keywords: explicit,
  } of policies) {
    const keywords =
      explicit ??
      {
        discount: ["discount", "percent", "finance"],
        legal: ["public", "legal", "catalogue", "draft"],
        support: ["guarantee", "support", "implementation"],
      }[id];
    const guardrail = await prisma.policyGuardrail.create({
      data: {
        orgId: org.id,
        name,
        description,
        keywords,
        severity,
        ruleType: "INTERNAL",
        clientId: id === "legal" ? client.id : null,
      },
    });
    ruleIds.set(guardrail.id, id);
  }
  const session = await meetingSessionService.startAdhoc(
    {
      clientId: client.id,
      title: meeting ? "Engineering review" : "Synthetic promotions",
    },
    participants.get("speaker")
  );
  const { sessionId } = session;
  if (profile || (report.mode === "grouped" && report.language === "en")) {
    const { pinReplay } = await import("@larity/stt/replay");
    report.marks = [];
    pinReplay(sessionId, {
      paired: false,
      evidence: false,
      dualUrgent: false,
      commercialCues: false,
      ...profile,
      mark(point) {
        report.marks.push({ ...point, at: now() });
      },
    });
  }
  const peer = await meetingSessionService.join(
    sessionId,
    participants.get("teammate")
  );
  browser = await openRenderer(
    [...participants.values()].map((userId) => ({
      sessionId,
      userId,
      disableExpiry: false,
    })),
    {
      accepted(viewer, receipt) {
        const ws = sockets.get(viewer);
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(receipt));
        }
      },
    }
  );
  probe = redis.duplicate();
  probe.on("message", (_ch, raw) => {
    const d = JSON.parse(raw);
    report.traces.push({
      at: now(),
      uid: d.utteranceId,
      dropped: d.dropped,
      invoked: d.tier4?.invoked,
      surfaced: d.tier4?.surfaced,
      incomplete: d.tier4?.incomplete,
      ms: d.latencyMs,
      decisionTokens: d.tier4?.tokens,
      classifier: d.tier2?.classifier,
      decisionTrace: d.tier4?.decisionTrace,
      followUpTrace: d.tier4?.followUpTrace,
    });
  });
  await probe.subscribe(`meeting.pipeline.${sessionId}`);
  const host = await connect(session, "speaker");
  await connect(peer, "teammate");
  await subscribeSession(sessionId);
  const deadline = performance.now() + 3000;
  while (
    [...participants.values()].some((id) => {
      const connection = getConnection(sessionId, id);
      return !connection || connection.socket.data.membershipCheck;
    })
  ) {
    assert(
      performance.now() < deadline,
      "A replay viewer did not complete registration"
    );
    await sleep(10);
  }
  return { host, sessionId };
}

async function connect(session, viewer) {
  const url = new URL(session.websocketUrl);
  url.hostname = "127.0.0.1";
  url.port = String(server.server.port);
  url.protocol = "ws:";
  const ws = new WebSocket(url);
  sockets.set(participants.get(viewer), ws);
  ws.onmessage = (e) => receive(JSON.parse(e.data), viewer, session.sessionId);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("WebSocket upgrade timeout")),
      10_000
    );
    ws.onopen = () => {
      clearTimeout(timeout);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("WebSocket upgrade failed"));
    };
  });
  return ws;
}

function receive(d, viewer, sessionId) {
  const at = now();
  if (names) {
    names.record(d, viewer, sessionId);
    if (d.utteranceId && d.speaker && d.sessionId === sessionId) {
      browser.send({ type: "turn", viewer: participants.get(viewer), turn: d });
    }
  }
  if (d.type === "audio_recorded") {
    report.acks[d.channel] = d.nextSequence;
  } else if (d.type === "stt_final" && viewer === "speaker") {
    report.stt.push({
      at,
      text: d.transcript,
      ch: d.channel,
      offset: d.start,
      duration: d.duration,
    });
  } else if (d.type === "alert" || d.type === "alert_retracted") {
    const userId = participants.get(viewer);
    const sequence = browser.event(userId, d);
    report.events.push({
      sequence,
      at,
      viewer,
      type: d.type,
      id: d.id,
      dualUrgent:
        d.type === "alert" && d.grouped === true
          ? d.dualUrgent === true
          : undefined,
      uid: d.triggerUtteranceId,
      category: d.category,
      triggerTier: d.triggerTier,
      claimIndex: d.claimIndex,
      severity: d.severity,
      reason: d.surfaceReason,
      title: d.title,
      message: d.message,
      topic: d.topicId,
      rule: d.guardrail?.name,
      ruleId: d.guardrail
        ? (ruleIds.get(d.guardrail.id) ?? "unknown")
        : undefined,
      scope: d.guardrail?.scope,
      configured: d.guardrail?.severity,
      routing: d.routing,
      recovered: d.recovered,
      wrongSession: d.sessionId !== undefined && d.sessionId !== sessionId,
      wrongRecipient: d.targetUserId !== undefined && d.targetUserId !== userId,
    });
  } else if (d.type?.includes("error") || d.code) {
    report.faults.push({ at, viewer, type: d.type, code: d.code });
  }
}

function schedule() {
  let count = 47;
  for (const clip of clips) {
    const first = clip.first ?? count;
    const last = first + Math.ceil(clip.pcm.length / 1024);
    report.cases.push({ id: clip.id, first, last });
    count = last + (meeting ? 320 : 140);
  }
  return input.frames ?? count;
}

function sendFrame(socket, seq, frameTs, signal, blank) {
  const index = report.cases.findIndex((c) => seq >= c.first && seq < c.last);
  const c = report.cases[index];
  const clip = clips[index];
  if (c && seq === c.first) {
    c.startMs = now();
    if (!meeting) {
      signal("vad_speaking");
    }
  }
  let data = blank;
  if (c) {
    const offset = (seq - c.first) * 1024;
    data = Buffer.alloc(1024);
    clip.pcm.copy(data, 0, offset, offset + 1024);
    const from = offset / 32;
    const until = from + 32;
    const sent = now();
    if (from < clip.speechMs && until >= clip.speechMs) {
      c.endMs = sent + clip.speechMs - until;
    }
    if (from < clip.phraseMs && until >= clip.phraseMs) {
      c.phraseEndMs = sent + clip.phraseMs - until;
    }
  }
  const track = clip?.channels?.[seq - c.first] ?? channel;
  socket.send(encodeAudio(0, seq, frameTs, track === 0 ? data : blank));
  socket.send(encodeAudio(1, seq, frameTs, track === 1 ? data : blank));
  if (meeting && seq % 1875 === 0) {
    console.log(
      "LARITY_PROGRESS " +
        JSON.stringify({
          second: seq * 0.032,
          acks: report.acks,
          stt: report.stt.length,
          traces: report.traces.length,
          events: report.events.length,
          errors: report.faults.length,
          rss: process.memoryUsage().rss,
        })
    );
  }
  if (c && seq === c.last - 1) {
    c.lastFrameMs = now();
    if (!meeting) {
      signal("vad_silence");
    }
  }
}

async function play(socket) {
  const count = schedule();
  const blank = Buffer.alloc(1024);
  const signal = (type) =>
    socket.send(
      JSON.stringify({ type, clientSendTs: Date.now(), clientTs: Date.now() })
    );
  report.startUtc = new Date().toISOString();
  signal("audio_stream_start");
  origin = performance.now();
  const base = Date.now();
  let maxLag = 0;
  for (let seq = 0; seq < count; seq++) {
    const at = seq * 32;
    if (now() < at) {
      await sleep(at - now());
    }
    maxLag = Math.max(maxLag, now() - at);
    assert(
      [...sockets.values()].every(
        (viewer) => viewer.readyState === WebSocket.OPEN
      ),
      "A replay viewer disconnected"
    );
    sendFrame(socket, seq, base + at, signal, blank);
  }
  report.lagMs = maxLag;
  report.sentMs = now();
  report.frames = count;
  socket.send(
    JSON.stringify({
      type: "audio_end",
      complete: true,
      nextSequence: [count, count],
    })
  );
  for (let i = 0; i < 100 && report.acks.some((n) => n !== count); i++) {
    await sleep(30);
  }
  report.drainMs = now() - report.sentMs;
  return base;
}

function attachDisplayObservations(screens, base) {
  for (const event of report.events) {
    if (event.type === "alert_retracted") {
      const viewer = participants.get(event.viewer);
      const matches = browser.removals.filter(
        (r) =>
          r.sequence === event.sequence &&
          r.id === event.id &&
          r.viewer === viewer
      );
      const panel = screens.find((s) => s.viewer === viewer);
      if (
        matches.length === 1 &&
        panel &&
        !panel.ids.includes(event.id) &&
        !panel.history.includes(event.id)
      ) {
        event.removal = {
          status: matches[0].status,
          at: Math.round(matches[0].at - base),
        };
      }
      continue;
    }
    const rendered = browser.events.find(
      (row) =>
        row.viewer === participants.get(event.viewer) && row.id === event.id
    );
    if (rendered && event.type === "alert") {
      event.renderMs = Math.round(rendered.at - base);
      event.reasonBox = rendered.reasonBox;
    }
  }
}

async function finalize(sessionId, base) {
  await names?.settled();
  await closeRecording(sessionId);
  await sleep(400);
  const screens = await browser.snapshot();
  if (names) {
    const { currentMappings } = await import(
      "../../../packages/meeting-mode/src/transcript/speakers/mappings"
    );
    report.names = names.score({
      mappings: await currentMappings(sessionId),
      screens,
    });
  }
  attachDisplayObservations(screens, base);
  const runtime = await prisma.meetingRuntime.findUniqueOrThrow({
    where: { sessionId },
    select: {
      state: true,
      manifest: true,
      turns: {
        orderBy: [{ offsetSamples: "asc" }, { revision: "asc" }],
        select: {
          turnId: true,
          revision: true,
          analysis: true,
          text: true,
          channel: true,
          offsetSamples: true,
          lengthSamples: true,
          speaker: true,
        },
      },
    },
  });
  report.state = runtime.state;
  report.finalSamples = runtime.manifest.finalSamples;
  report.turns = runtime.turns.map((t) => ({
    uid: t.turnId,
    revision: t.revision,
    text: t.text,
    ch: t.channel,
    startMs: Number(t.offsetSamples) / 16,
    durationMs: t.lengthSamples / 16,
    speaker: t.speaker.type,
    diarization: t.speaker.diarizationIndices,
    namedIndex: names?.namedIndex(t.speaker),
    ...(subjects
      ? { corrections: t.analysis?.outcome?.corrections ?? [] }
      : {}),
    findings: t.analysis?.outcome?.findings?.map((f) => ({
      category: f.category,
      description: f.description,
    })),
    verified: t.speaker.userId === participants.get("speaker"),
    state: t.analysis?.state,
    attempt: t.analysis?.attempt,
    reason: t.analysis?.reason,
  }));
  report.counters = getMetricsSnapshot().counters;
  if (outage) {
    assert(report.failedEmbeddings > 0, "Embedding fault was not exercised");
    assert.equal(report.counters["pipeline.embedding_requests_total"] ?? 0, 0);
  } else {
    report.failedEmbeddings =
      (report.counters["pipeline.embedding_errors_total"] ?? 0) +
      (report.counters["pipeline.embedding_cooldown_total"] ?? 0);
  }
  const stt = sttMetrics();
  report.transcriptionCounters = stt.counters;
  report.cueTiming = {
    providerLagMs: stt.histograms["stt.cue_provider_lag_ms"],
    quietMs: stt.histograms["stt.cue_quiet_ms"],
  };
  const durable =
    report.state === "SEALED" &&
    report.acks.every((n) => n === report.frames) &&
    report.finalSamples.every((n) => n === report.frames * 512);
  const tracks = map ? [...new Set(clips[0].channels)] : [channel];
  const recorded = report.cases.every(
    (c) =>
      Number.isFinite(c.endMs) &&
      tracks.every((track) =>
        report.turns.some(
          (t) =>
            t.ch === track && t.text.trim() && sourceClip(report.cases, t) === c
        )
      )
  );
  const receipts =
    report.transcriptionCounters["realtime.alert_ack_total"] ?? 0;
  const uniquePackets = new Set(
    report.events.map((e) => JSON.stringify([e.viewer, e.type, e.id]))
  );
  report.unconfirmedSignals = runtime.turns.reduce(
    (sum, t) =>
      sum +
      Object.values(t.analysis?.signals ?? {}).filter((x) => !x.delivered)
        .length,
    0
  );
  if (profile) {
    assert(
      report.events.every(
        (e) => e.type !== "alert" || e.dualUrgent === profile.dualUrgent
      ),
      "Unexpected grouped packet layout"
    );
  }
  report.integrity = {
    speakerSignals:
      report.unconfirmedSignals === 0 &&
      !report.counters["pipeline.speaker_signal_failed_total"] &&
      !report.counters["pipeline.speaker_signal_fenced_total"],
    receipts:
      env.LIVE_ALERT_MODE !== "grouped" ||
      (receipts === uniquePackets.size &&
        !report.transcriptionCounters["realtime.alert_receipt_failed_total"]),
    durable,
    recorded,
    isolated: !report.events.some((e) => e.wrongSession || e.wrongRecipient),
  };
}

async function run() {
  const { host, sessionId } = await setup();
  const base = await play(host);
  await finalize(sessionId, base);
  if (mini) {
    report.localEmbedding = mini.stats();
    const { requests, completed } = report.localEmbedding;
    report.integrity.localEmbeddings =
      completed > 0 &&
      completed === requests &&
      requests === report.counters["pipeline.embedding_requests_total"] &&
      report.failedEmbeddings === 0;
  }
  console.log(`LARITY_AUDIO ${JSON.stringify(report)}`);
  return (
    Object.values(report.integrity).every(Boolean) &&
    (!names || report.names.deliveryPassed)
  );
}

let code = 1;
try {
  code = (await run()) ? 0 : 1;
} finally {
  for (const socket of sockets.values()) {
    socket.close(1000);
  }
  mini?.close();
  probe?.disconnect();
  server?.stop();
  await browser?.close();
  await prisma.$disconnect();
}
process.exit(code);
