import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { file, serve, sleep } from "bun";
import { validReasonBox } from "./display.js";

function withTimeout(promise, message, ms = 12_000) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// Only serve the compiled fixture, never a working tree or development server.
// The browser receives test events over a per-process loopback channel.
export async function openRenderer(viewers, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "larity-render-"));
  const dist = join(dir, "dist");
  let browser, server, peer, exited;
  const events = [];
  const removals = [];
  let sequence = 0;
  const token = crypto.randomUUID();
  let snapshot,
    invalidDisplay = false;
  const ready = Promise.withResolvers();
  const send = (packet) => peer.send(JSON.stringify(packet));
  const close = async () => {
    peer?.close();
    server?.stop(true);
    if (browser && browser.exitCode === null) {
      browser.kill("SIGTERM");
      await Promise.race([exited, sleep(2000)]);
      if (browser.exitCode === null && browser.signalCode === null) {
        browser.kill("SIGKILL");
      }
    }
    rmSync(dir, { force: true, recursive: true, maxRetries: 3 });
  };
  try {
    execFileSync("node", [join(import.meta.dir, "renderer/build.mjs"), dist], {
      stdio: "inherit",
    });
    const assets = new Set(
      readdirSync(join(dist, "assets")).map((f) => `/assets/${f}`)
    );
    server = serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req, srv) {
        const url = new URL(req.url);
        if (assets.has(url.pathname)) {
          return new Response(file(join(dist, url.pathname)));
        }
        if (url.searchParams.get("run") !== token) {
          return new Response("Unknown run", { status: 404 });
        }
        if (url.pathname === "/") {
          return new Response(file(join(dist, "index.html")));
        }
        if (
          url.pathname === "/events" &&
          req.headers.get("origin") === srv.url.origin &&
          !peer &&
          srv.upgrade(req)
        ) {
          return;
        }
        return new Response("Unknown path", { status: 404 });
      },
      websocket: {
        open(ws) {
          peer = ws;
          send({ type: "mount", viewers });
        },
        message(_ws, raw) {
          const report = JSON.parse(String(raw));
          if (report.type === "ready") {
            ready.resolve();
          }
          if (report.type === "snapshot") {
            snapshot?.resolve(report.panels);
          }
          if (report.type === "accepted") {
            options.accepted?.(report.viewer, report.receipt);
          }
          if (report.type === "removal") {
            removals.push(report);
          }
          if (report.type === "display") {
            invalidDisplay ||= !validReasonBox(report.reasonBox);
            events.push(report);
          }
        },
      },
    });
    const url = new URL(server.url);
    url.searchParams.set("run", token);
    const args = [
      "--headless",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1100,820",
      `--user-data-dir=${join(dir, "profile")}`,
      url.href,
    ];
    browser = spawn(
      options.executable ?? process.env.CHROME_BIN ?? "google-chrome",
      args,
      {
        stdio: ["ignore", "ignore", options.verbose ? "inherit" : "ignore"],
        env: { PATH: process.env.PATH, HOME: dir, LANG: "en_US.UTF-8" },
      }
    );
    exited = new Promise((resolve) => {
      browser.once("exit", (code) => {
        resolve();
        ready.reject(new Error(`Renderer exited (${code})`));
      });
      browser.once("error", (err) => {
        resolve();
        ready.reject(err);
      });
    });
    await withTimeout(ready.promise, "Renderer did not become ready");
    return {
      send,
      events,
      close,
      removals,
      event(viewer, event) {
        sequence++;
        send({ type: "event", viewer, event, sequence });
        return sequence;
      },
      async snapshot() {
        snapshot = Promise.withResolvers();
        send({ type: "snapshot" });
        const result = await withTimeout(
          snapshot.promise,
          "Renderer stopped responding"
        );
        if (invalidDisplay) {
          throw new Error("Missing or clipped reason visibility");
        }
        return result;
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}
