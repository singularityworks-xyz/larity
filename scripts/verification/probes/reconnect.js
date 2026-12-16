import { mock } from "bun:test";
import { strictEqual } from "node:assert/strict";
import { resolveSync as bunResolveSync, sleep as bunSleep } from "bun";
import { check } from "../check.js";

const root = process.cwd();
const src = `${root}/apps/realtime/src`;
const pub = [];
const jobs = [];
const uploads = [];
const active = new Set();
const mockPackage = (name, exports) =>
  mock.module(bunResolveSync(name, root), () => exports);
mockPackage("@larity/stt", {
  sessionManager: {
    hasSession: (id) => active.has(id),
    createSession: (id) => active.add(id),
    connectSession() {
      /* fixture */
    },
    closeSession: (id) => active.delete(id),
  },
});
mockPackage("@larity/jobs", {
  transcribeQueue: { add: async (_name, payload) => jobs.push(payload) },
});
mockPackage("@larity/db/redis", {
  redis: {
    hget: async () => "meeting",
    publish: async (channel) => pub.push(channel),
  },
});
mock.module(`${src}/events/redis/subscriber.ts`, () => ({
  subscribeSession: () => Promise.resolve(),
  unsubscribeSession: () => Promise.resolve(),
}));
mockPackage("@aws-sdk/lib-storage", {
  Upload: class {
    gate = Promise.withResolvers();
    constructor(args) {
      uploads.push({ key: args.params.Key, gate: this.gate });
    }
    done() {
      return this.gate.promise;
    }
    on() {
      /* fixture */
    }
  },
});
mockPackage("@larity/infra/s3", {
  getS3Config: () => ({ bucket: "local" }),
  createS3Client: () => ({
    send: () => Promise.resolve(),
    destroy() {
      /* fixture */
    },
  }),
});
const { onOpen } = await import(`${src}/transport/on-open.ts`);
const { onClose } = await import(`${src}/transport/on-close.ts`);
const { getStreamer } = await import(`${src}/audio/registry.ts`);
const host = () => ({
  data: {
    sessionId: "s",
    orgId: "o",
    role: "host",
    userId: "h",
    connectedAt: Date.now(),
  },
  send() {
    /* fixture */
  },
  close() {
    /* fixture */
  },
});
const original = host();
onOpen(original);
onClose(original, 1006, "temporary network drop");
onOpen(host());
console.log("reconnected recorder exists:", !!getStreamer("s"));
for (const upload of uploads.slice(0, 2)) {
  upload.gate.resolve();
}
await bunSleep(25);
console.log("published:", pub, "batch jobs:", jobs.length);
console.log(
  "recording keys:",
  uploads.map((u) => u.key)
);
console.log(
  "after old upload completes, current recorder exists:",
  !!getStreamer("s")
);
check(
  "recorder",
  [jobs.length, Boolean(getStreamer("s"))],
  [0, true],
  [0, true]
);

strictEqual(uploads.length, 2);
strictEqual(pub.includes("realtime.session.end"), false);
