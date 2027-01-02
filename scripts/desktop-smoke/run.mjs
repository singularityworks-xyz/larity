import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  meetingId,
  transcriptFixture,
  turnCount,
} from "./transcript-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "../../apps/desktop");
const target = resolve(
  process.env.CARGO_TARGET_DIR ?? join(desktop, "src-tauri/target")
);
const runs = Number(process.env.LARITY_SMOKE_RUNS ?? 1);
if (!Number.isSafeInteger(runs) || runs < 1) {
  throw new Error("LARITY_SMOKE_RUNS must be a positive integer");
}
const packageMac = process.env.LARITY_SMOKE_DMG === "1";
if (packageMac && (process.platform !== "darwin" || process.arch !== "arm64")) {
  throw new Error("DMG validation requires Apple Silicon");
}
const release = packageMac || process.env.LARITY_SMOKE_RELEASE === "1";
const profile = release ? "release" : "debug";
const temp = mkdtempSync(join(here, "..", ".smoke-"));
const read = (file) => readFileSync(join(temp, file), "utf8");
const write = (file, data) => writeFileSync(join(temp, file), data);
const run = (command, args, cwd, env = {}) =>
  execFileSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
const probeId = randomUUID();
const observations = new Map();
let sessionRequests = 0;
let signedIn = false;
let registrations = 0;
const register = process.env.LARITY_SMOKE_REGISTER === "1";
const reviewOnly = process.env.LARITY_SMOKE_REVIEW_ONLY === "1";
const user = {
  id: "synthetic",
  name: "Test User",
  email: "fixture@example.invalid",
};
let result;
const reviewRequests = [];
let reviewTimings;
function respondWithSession(res) {
  sessionRequests++;
  res.setHeader("Content-Type", "application/json");
  if (!(reviewOnly || observations.has("offline"))) {
    if (process.env.LARITY_SMOKE_STALL === "1") {
      // Leave the session request unanswered until the real client aborts.
      const started = Date.now();
      res.once("close", () => {
        const elapsed = Date.now() - started;
        console.log("Session request closed after", elapsed, "ms");
        if (elapsed < 19_000 || elapsed > 30_000) {
          result.reject(new Error("Unexpected session timeout"));
        }
        observations.set("aborted", performance.now());
      });
      return;
    }
    res.statusCode = 503;
    res.end('{"message":"Service unavailable"}');
    return;
  }
  res.end(
    signedIn
      ? JSON.stringify({ user, session: { id: "fixture", userId: user.id } })
      : "null"
  );
}
function respondToOrganization(res) {
  res.setHeader("Content-Type", "application/json");
  if (!observations.has("onboarding")) {
    res.statusCode = 409;
    res.end(
      JSON.stringify({
        success: false,
        error: "Organization with this slug already exists",
      })
    );
    return;
  }
  user.orgId = "fixture-org";
  res.end(JSON.stringify({ success: true, data: { id: user.orgId } }));
}
function respondToAuth(req, res) {
  if (register) {
    registrations++;
  } else if (!observations.has("retry-login")) {
    req.socket.destroy();
    return;
  }
  signedIn = true;
  res.setHeader("Content-Type", "application/json");
  // Keep the session in memory. No credential is issued or stored.
  res.end(JSON.stringify({ user, redirect: false }));
}
function respondToReview(req, res) {
  const request = new URL(req.url ?? "/", "http://fixture.invalid");
  const fixture = signedIn ? transcriptFixture(request) : undefined;
  if (request.pathname === `/api/meetings/${meetingId}/transcript`) {
    result.reject(new Error("Review requested the full transcript"));
  }
  if (fixture !== undefined) {
    if (request.pathname.endsWith("/transcript-review")) {
      reviewRequests.push({
        query: request.search,
        total: fixture.total,
        turns: fixture.turns.length,
      });
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: true, data: fixture }));
    return true;
  }
  return false;
}
const authPath = register ? "/auth/sign-up/email" : "/auth/sign-in/email";
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/auth/get-session") {
    respondWithSession(res);
    return;
  }
  if (req.url === authPath && req.method === "POST") {
    respondToAuth(req, res);
    return;
  }
  if (signedIn && req.url === "/api/orgs" && req.method === "POST") {
    respondToOrganization(res);
    return;
  }
  if (respondToReview(req, res)) {
    return;
  }
  if (req.url === "/probe" && req.method === "POST") {
    let message = "";
    for await (const piece of req) {
      message += piece;
    }
    console.log("WebView", message);
    if (message.startsWith("failed")) {
      console.log("Transcript requests before failure", reviewRequests);
      result.reject(new Error(message));
    }
    if (message.startsWith("review timings ")) {
      reviewTimings = JSON.parse(message.slice("review timings ".length));
    }
    observations.set(message, performance.now());
    if (message === "passed") {
      result.resolve();
    }
  } else if (!observations.has(req.url?.split("/observed/")[1])) {
    res.statusCode = 404;
  }
  res.end();
});

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const files = execFileSync("git", ["ls-files", "-z", "--", "."], {
    cwd: desktop,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  for (const file of files) {
    const dest = join(temp, file);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(desktop, file), dest);
  }
  // Preserve any desktop-specific Bun resolutions when the workspace hoists
  // another version of a package for a different app.
  const modules = join(desktop, "node_modules");
  if (existsSync(modules)) {
    symlinkSync(modules, join(temp, "node_modules"), "junction");
  }
  const config = JSON.parse(read("src-tauri/tauri.conf.json"));
  config.identifier = `com.larity.smoke.x${probeId}`;
  // On WebKitGTK a private main window and a normal overlay can end up
  // with different URI scheme registrations. Isolate the whole app instead.
  config.app.windows[0].incognito = process.platform === "darwin";
  config.plugins["deep-link"].desktop.schemes = [];
  config.app.security.csp = config.app.security.csp.replace(
    "connect-src ",
    `connect-src ${origin} `
  );
  write("src-tauri/tauri.conf.json", JSON.stringify(config));
  const caps = JSON.parse(read("src-tauri/capabilities/default.json"));
  caps[0].permissions.find((p) => p.identifier === "http:default").allow = [
    { url: `${origin}/*` },
  ];
  write("src-tauri/capabilities/default.json", JSON.stringify(caps));
  for (const file of ["index.html", "overlay.html"]) {
    write(
      file,
      read(file).replace(
        "</body>",
        '<script type="module" src="/src/probe.js"></script></body>'
      )
    );
  }
  copyFileSync(join(here, "probe.js"), join(temp, "src/probe.js"));
  const frontend = {
    VITE_SMOKE_REGISTER: register ? "1" : "0",
    VITE_SMOKE_REVIEW_ONLY: reviewOnly ? "1" : "0",
    VITE_CONTROL_URL: origin,
    VITE_WS_URL: origin.replace("http", "ws"),
  };
  const exe = packageMac ? buildDmg(frontend, config) : buildExample(frontend);
  const env = { ...process.env };
  if (process.platform === "linux") {
    env.XDG_CONFIG_HOME = join(temp, "profile/config");
    env.XDG_CACHE_HOME = join(temp, "profile/cache");
    env.XDG_DATA_HOME = join(temp, "profile/data");
    env.XDG_STATE_HOME = join(temp, "profile/state");
  }
  if (process.platform === "win32") {
    env.WEBVIEW2_USER_DATA_FOLDER = join(temp, "profile");
    // Cargo copies native dependencies (including ONNX Runtime) beside the binary.
    env.PATH = `${join(target, profile)};${process.env.PATH}`;
  }
  const samples = [];
  for (let index = 0; index < runs; index++) {
    // Each new process must finish and release its single-instance lock.
    samples.push(await launch(exe, env));
  }
  console.log(
    reviewOnly
      ? "Verified native 50,000-turn review"
      : "Verified session recovery, authentication, organization setup, overlay lifecycle and 50,000-turn review"
  );
  if (runs > 1) {
    console.log(
      "WebView timings in ms",
      JSON.stringify({ profile, samples, summary: summarize(samples) })
    );
  }
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}

function summarize(samples) {
  return Object.fromEntries(
    Array.from(new Set(samples.flatMap(Object.keys))).map((key) => {
      const sorted = samples
        .map((sample) => sample[key])
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
      const half = sorted.length / 2;
      return [
        key,
        {
          median: (sorted[Math.floor(half)] + sorted[Math.ceil(half) - 1]) / 2,
          p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
          min: sorted[0],
          max: sorted.at(-1),
        },
      ];
    })
  );
}

function elapsed(start, end) {
  const ms = observations.get(end) - observations.get(start);
  if (!Number.isFinite(ms) || ms < 0) {
    throw new Error(`Missing timing for ${end}`);
  }
  return Math.round(ms);
}

async function launch(exe, env) {
  user.orgId = reviewOnly ? "fixture-org" : undefined;
  signedIn = reviewOnly;
  registrations = 0;
  sessionRequests = 0;
  reviewRequests.length = 0;
  reviewTimings = undefined;
  result = Promise.withResolvers();
  observations.clear();
  observations.set("spawn", performance.now());
  const app = spawn(exe, [], { cwd: temp, stdio: "inherit", env });
  app.once("error", result.reject);
  app.once("exit", (code) => result.reject(new Error(`Early exit ${code}`)));
  const deadline = setTimeout(
    () => result.reject(new Error("No WebView completion within 60s")),
    60_000
  );
  try {
    await result.promise;
    if (
      !(
        reviewOnly ||
        (sessionRequests &&
          (process.env.LARITY_SMOKE_STALL !== "1" ||
            observations.has("aborted")) &&
          signedIn &&
          user.orgId &&
          (register ? registrations === 1 : observations.has("retry-login")) &&
          ["offline", "login", "devices", "onboarding", "alpha", "bravo"].every(
            (id) => observations.has(id)
          ))
      )
    ) {
      throw new Error("Missing smoke check");
    }
    if (
      !(reviewTimings && observations.has("brief-pdf")) ||
      reviewRequests.length === 0 ||
      reviewRequests.some((page) => page.turns > 50)
    ) {
      throw new Error("Review did not use bounded page responses");
    }
    if (reviewRequests.filter((page) => page.query === "").length !== 1) {
      throw new Error("Review requested the initial page more than once");
    }
    const seek = reviewRequests.findIndex(
      (page) =>
        Number(new URLSearchParams(page.query).get("time")) === turnCount * 2
    );
    const resultSearch = reviewRequests.findIndex(
      (page) => new URLSearchParams(page.query).get("q") === "Transcript turn"
    );
    if (
      seek < 0 ||
      resultSearch < seek ||
      reviewRequests.slice(seek + 1, resultSearch).some((page) => {
        const after = new URLSearchParams(page.query).get("after");
        return after !== null && Number(after) < 49_000;
      })
    ) {
      throw new Error(
        "Timeline seek fetched transcript pages before its target"
      );
    }
    const filtered = reviewRequests.filter(
      (page) => new URLSearchParams(page.query).get("q") === "Transcript turn"
    );
    if (
      filtered.filter((page) => page.total === 49_999).length !== 1 ||
      !filtered.some(
        (page) =>
          new URLSearchParams(page.query).get("count") === "omit" &&
          page.turns > 0 &&
          page.total === undefined
      )
    ) {
      throw new Error("Filtered review did not reuse its initial count");
    }
    console.log(
      "Transcript pages",
      reviewRequests.length,
      "largest page",
      Math.max(...reviewRequests.map((page) => page.turns))
    );
    return {
      firstScript: elapsed("spawn", "started"),
      ...(reviewOnly
        ? {}
        : {
            retryReady: elapsed("spawn", "offline"),
            firstOverlay: elapsed("open-alpha", "alpha"),
            reopenedOverlay: elapsed("open-bravo", "bravo"),
          }),
      ...reviewTimings,
    };
  } finally {
    clearTimeout(deadline);
    if (app.pid && app.exitCode === null && app.signalCode === null) {
      const exit = once(app, "exit");
      app.kill();
      await exit;
    }
  }
}

function buildExample(frontend) {
  mkdirSync(join(temp, "src-tauri/examples"));
  copyFileSync(
    join(temp, "src-tauri/src/main.rs"),
    join(temp, "src-tauri/examples/webview_smoke.rs")
  );
  run("bun", ["run", "build"], temp, frontend);
  run(
    "cargo",
    [
      "build",
      ...(release ? ["--release"] : []),
      "--example",
      "webview_smoke",
      "--features",
      "tauri/custom-protocol",
      "--locked",
    ],
    join(temp, "src-tauri"),
    { CARGO_TARGET_DIR: target }
  );
  return join(
    target,
    profile,
    "examples",
    process.platform === "win32" ? "webview_smoke.exe" : "webview_smoke"
  );
}

function buildDmg(frontend, config) {
  // Never replace an ordinary app bundle or register the production scheme.
  const output = join(target, "smoke-dmg");
  run(
    "bun",
    [
      "run",
      "tauri",
      "build",
      "--ci",
      "--no-sign",
      "--bundles",
      "app,dmg",
      "--",
      "--locked",
    ],
    temp,
    {
      ...frontend,
      CI: "true",
      CARGO_TARGET_DIR: output,
    }
  );
  const bundle = join(output, "release/bundle");
  const images = join(bundle, "dmg");
  const image = readdirSync(images).find(
    (file) => file === `larity_${config.version}_aarch64.dmg`
  );
  if (!image) {
    throw new Error("Missing arm64 smoke disk image");
  }
  const installed = join(temp, "copied.app");
  run(
    "bash",
    [
      join(here, "../test-desktop-macos.sh"),
      join(images, image),
      join(bundle, "macos/larity.app"),
      installed,
      config.identifier,
    ],
    temp
  );
  return join(installed, "Contents/MacOS/larity");
}
