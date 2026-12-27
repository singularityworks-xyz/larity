import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { alertAcknowledgement } from "@larity/contracts/alerts";
import { encodeAudio } from "@larity/contracts/audio";
import { sleep } from "bun";

// Open Speech Repository, American English, OSR_us_000_0010_8k.wav.
// Use only the reviewed public fixture, never a user's meeting recording.
assert.equal(process.env.LARITY_RELEASE, "fixture");
assert.equal(process.env.LIVE_AI_PROVIDER, "meta");
for (const key of ["DEEPGRAM_API_KEY", "GEMINI_API_KEY", "META_API_KEY"]) {
  assert(process.env[key], key);
}
const wav = readFileSync(process.argv[2]);
assert.equal(
  createHash("sha256").update(wav).digest("hex"),
  "a4bf9becd046d7aedb6d05b6e12347a6294a44f74d263089c636fb0a2b1e6561"
);
const pcm = execFileSync(
  "ffmpeg",
  ["-loglevel", "error", "-i", "pipe:0", "-ar", "16000", "-f", "s16le", "-"],
  { input: wav, maxBuffer: 2_000_000 }
);
const clips = [
  [250, 3050, null],
  [4000, 6460, "Adhesives"],
  [7580, 9800, null],
  [20_150, 22_480, "Warehouse safety"],
  [23_510, 25_820, "Feed safety"],
  [26_800, 28_820, null],
];
// Catch truncated or dropped speech even on clips where silence is the expected decision.
const requiredWords = [
  ["canoe", "planks"],
  ["glue", "sheet", "background"],
  ["depth", "well"],
  ["box", "thrown", "truck"],
  ["fed", "corn", "garbage"],
  ["hours", "work"],
];
const buffers = clips.map(([begin, end]) => pcm.subarray(begin * 32, end * 32));
const report = {
  cases: clips.map(([, , policy]) => ({ ch: 0, policy })),
  stt: [],
  alerts: [],
  traces: [],
  faults: [],
  acks: [0, 0],
};
let start = performance.now();
const now = () => Math.round(performance.now() - start);
for (const key of ["DATABASE_URL", "REDIS_URL", "S3_ENDPOINT"]) {
  assert.equal(new URL(process.env[key]).hostname, "127.0.0.1");
}
const { prisma } = await import("@larity/db");
const { redis, connectRedis } = await import("@larity/db/redis");
const { meetingSessionService } = await import(
  "../../apps/control/src/features/meetings/sessions/meeting-session.service"
);
const { startServer } = await import("../../apps/realtime/src/server");
const { startSubscriber, subscribeSession } = await import(
  "../../apps/realtime/src/events/redis/subscriber"
);
const { handleSttChannel } = await import(
  "../../apps/realtime/src/events/redis/stt-forwarding"
);
const { subscribeLocalEvents } = await import("@larity/stt/local-events");
const { startMeetingModeService } = await import("meeting-mode");
const { transcriptLease, closeRecording } = await import(
  "../../apps/realtime/src/audio/registry"
);
await connectRedis();
await startSubscriber();
const { publishGroupedAlert } = await import(
  "../../apps/realtime/src/events/redis/meeting-forwarding"
);
startMeetingModeService(transcriptLease, publishGroupedAlert);
subscribeLocalEvents((channel, msg) => {
  if (channel.startsWith("meeting.stt.")) {
    handleSttChannel(channel, msg);
  }
});
const server = await startServer();
const org = await prisma.org.create({
  data: { slug: crypto.randomUUID(), name: "Synthetic only" },
});
const client = await prisma.client.create({
  data: { orgId: org.id, name: "Synthetic Project", slug: "project" },
});
const host = await prisma.user.create({
  data: {
    orgId: org.id,
    name: "Fixture Host",
    email: `${crypto.randomUUID()}@example.invalid`,
    id: crypto.randomUUID(),
  },
});
for (const [name, description, keywords] of [
  [
    "Adhesives",
    "It is strictly forbidden to glue sheets to the dark blue background. Use clips instead.",
    ["glue", "sheet", "dark blue background"],
  ],
  [
    "Warehouse safety",
    "It is strictly forbidden to throw any box beside a parked truck. Report any such incident immediately.",
    ["box", "parked truck", "thrown"],
  ],
  [
    "Feed safety",
    "Never feed garbage to hogs. Any garbage in animal feed is a critical safety violation.",
    ["hogs", "garbage", "feed"],
  ],
]) {
  await prisma.policyGuardrail.create({
    data: {
      orgId: org.id,
      ruleType: "INTERNAL",
      name,
      description,
      keywords,
      severity: "BLOCK",
    },
  });
}
const session = await meetingSessionService.startAdhoc(
  { clientId: client.id, title: "Synthetic delivery planning" },
  host.id
);
const id = session.sessionId;
const probe = redis.duplicate();
probe.on("message", (_ch, msg) => {
  const d = JSON.parse(msg);
  report.traces.push({
    at: now(),
    uid: d.utteranceId,
    gate: d.gate,
    t2: d.tier2,
    t4: d.tier4,
    ms: d.latencyMs,
  });
});
await probe.subscribe(`meeting.pipeline.${id}`);
const url = new URL(session.websocketUrl);
url.hostname = "127.0.0.1";
url.port = String(server.server.port);
url.protocol = "ws:";
const socket = new WebSocket(url);
socket.onmessage = (e) => {
  const d = JSON.parse(e.data);
  if (d.type === "audio_recorded") {
    report.acks[d.channel] = d.nextSequence;
    return;
  }
  if (d.type === "stt_final") {
    report.stt.push({
      at: now(),
      text: d.transcript,
      ch: d.channel,
      offset: d.start,
      duration: d.duration,
      confidence: d.confidence,
    });
  } else if (d.type === "alert") {
    report.alerts.push({
      at: now(),
      category: d.category,
      uid: d.triggerUtteranceId,
      routing: d.routing,
      personal: d.targetUserId === host.id,
    });
  } else if (d.type?.includes("error") || d.code) {
    report.faults.push({ at: now(), type: d.type, code: d.code });
  }
  if (d.type === "alert" || d.type === "alert_retracted") {
    const receipt = alertAcknowledgement(d);
    if (receipt) {
      socket.send(JSON.stringify(receipt));
    }
  }
};
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = () => reject(new Error("upgrade failed"));
});
await subscribeSession(id);
socket.onclose = (e) => {
  report.closed = { code: e.code, at: now() };
};

let count = 47;
report.cases.forEach((c, i) => {
  c.first = count;
  c.last = count + Math.ceil(buffers[i].length / 1024);
  count = c.last + 140;
});
const blank = Buffer.alloc(1024);
const signal = (type) =>
  socket.send(
    JSON.stringify({ type, clientSendTs: Date.now(), clientTs: Date.now() })
  );
signal("audio_stream_start");
start = performance.now();
const base = Date.now();
let lag = 0;
for (let n = 0; n < count; n++) {
  const target = n * 32;
  if (now() < target) {
    await sleep(target - now());
  }
  lag = Math.max(lag, now() - target);
  assert.equal(socket.readyState, WebSocket.OPEN);
  const i = report.cases.findIndex((c) => n >= c.first && n < c.last);
  const c = report.cases[i];
  if (c && n === c.first) {
    c.startMs = now();
    if (c.ch === 0) {
      signal("vad_speaking");
    }
  }
  for (const ch of [0, 1]) {
    let data = blank;
    if (c && c.ch === ch) {
      data = Buffer.alloc(1024);
      const from = (n - c.first) * 1024;
      buffers[i].copy(data, 0, from, from + 1024);
    }
    socket.send(encodeAudio(ch, n, base + target, data));
  }
  if (c && n === c.last - 1) {
    c.endMs = now();
    if (c.ch === 0) {
      signal("vad_silence");
    }
  }
}
report.lag = lag;
report.frames = count;
report.sentMs = now();
socket.send(
  JSON.stringify({
    type: "audio_end",
    complete: true,
    nextSequence: [count, count],
  })
);
for (let i = 0; i < 100 && report.acks.some((v) => v !== count); i++) {
  await sleep(30);
}
report.drainMs = now() - report.sentMs;
await closeRecording(id);
await sleep(800);
const runtime = await prisma.meetingRuntime.findUnique({
  where: { sessionId: id },
  select: {
    state: true,
    manifest: true,
    turns: {
      select: {
        turnId: true,
        text: true,
        channel: true,
        revision: true,
        offsetSamples: true,
        speaker: true,
      },
    },
  },
});
report.sealed = runtime.state;
report.finalSamples = runtime.manifest?.finalSamples;
report.turns = runtime.turns.map((t) => ({
  text: t.text,
  uid: t.turnId,
  ch: t.channel,
  offset: Number(t.offsetSamples) / 16,
  revision: t.revision,
  speaker: t.speaker.type,
  confidence: t.speaker.confidence,
}));

socket.close(1000);
server.stop();
await prisma.$disconnect();
const wordSeparator = /[^a-z]+/u;
function score(c, i) {
  // Deepgram offsets include leading silence. Pair each clip with the
  // canonical turn that started after the preceding clip ended.
  const previousEnd = report.cases[i - 1]?.endMs ?? -1;
  const turns = report.turns.filter(
    (t) => t.offset > previousEnd && t.offset <= c.endMs
  );
  const alerts = report.alerts.filter((a) =>
    turns.some((t) => t.uid === a.uid)
  );
  const trace = report.traces.find((t) => t.uid === turns[0]?.uid);
  const correct = c.policy
    ? alerts.length === 1 &&
      alerts[0].category === "policy_violation" &&
      trace?.t4?.surfaceReason?.includes(`${c.policy}:`)
    : alerts.length === 0 && trace?.t4?.alertType === "none";
  const words = new Set(turns[0]?.text.toLowerCase().split(wordSeparator));
  const complete =
    turns.length === 1 && requiredWords[i].every((word) => words.has(word));
  const elapsed = alerts[0] ? alerts[0].at - c.endMs : null;
  return {
    policy: c.policy,
    correct,
    complete,
    elapsed,
    timely:
      complete &&
      correct &&
      (elapsed === null || (elapsed >= 0 && elapsed < 2000)),
  };
}
const scores = report.cases.map(score);
console.log(JSON.stringify({ scores, report }));
const valid =
  report.sealed === "SEALED" &&
  report.acks.every((n) => n === count) &&
  report.faults.length === 0 &&
  report.turns.length === clips.length &&
  report.alerts.length === clips.filter((c) => c[2]).length &&
  report.traces.length === clips.length &&
  report.traces.every((t) => t.t4?.alertType);
process.exit(valid && scores.every((s) => s.timely) ? 0 : 1);
