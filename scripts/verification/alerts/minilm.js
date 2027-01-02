import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { distribution } from "./soak-metrics.js";

export function validateEmbedding(row) {
  assert(Array.isArray(row.vector) && row.vector.length === 384);
  assert(row.vector.every(Number.isFinite));
  assert(Math.abs(Math.hypot(...row.vector) - 1) < 0.0001);
  assert(Number.isFinite(row.cpuMs) && row.cpuMs >= 0);
  assert(Number.isInteger(row.rssKiB) && row.rssKiB > 0);
  assert.equal(typeof row.truncated, "boolean");
}

export async function startMiniLM(directory) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.LARITY_RELEASE, "fixture");
  const child = spawn(
    join(directory, "venv/bin/python"),
    ["-I", join(import.meta.dir, "minilm.py"), directory],
    { stdio: ["pipe", "pipe", "inherit"], env: { OPENBLAS_NUM_THREADS: "1" } }
  );
  const pending = new Map();
  let sequence = 0;
  let stopped = false;
  const times = [];
  let rssKiB = 0;
  let truncated = 0;
  let cpuMs = 0;
  function close() {
    if (stopped) {
      return;
    }
    stopped = true;
    for (const entry of pending.values()) {
      entry.reject(new Error("MiniLM stopped"));
    }
    pending.clear();
    child.kill();
  }
  child.on("error", close);
  child.stdin.on("error", close);
  child.on("exit", close);
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const row = JSON.parse(line);
      const entry = pending.get(row.id);
      if (!entry) {
        return;
      }
      validateEmbedding(row);
      pending.delete(row.id);
      if (row.id > 1) {
        times.push(performance.now() - entry.start);
        cpuMs += row.cpuMs;
        rssKiB = Math.max(rssKiB, row.rssKiB);
        if (row.truncated) {
          truncated++;
        }
        if (times.length % 20 === 0) {
          console.error("MiniLM completed", times.length);
        }
      }
      entry.resolve(row.vector);
    } catch {
      close();
    }
  });
  async function request(text, signal) {
    signal.throwIfAborted();
    assert(!stopped && pending.size < 32, "MiniLM unavailable");
    const id = ++sequence;
    const abort = () => {
      pending.get(id)?.reject(new Error("MiniLM timed out"));
      pending.delete(id);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, start: performance.now() });
        child.stdin.write(`${JSON.stringify({ id, text })}\n`);
      });
    } finally {
      signal.removeEventListener("abort", abort);
      pending.delete(id);
    }
  }
  try {
    await request("Warm up local inference.", AbortSignal.timeout(15_000));
  } catch (error) {
    close();
    throw error;
  }
  return {
    request,
    close,
    stats: () => ({
      model: "all-MiniLM-L6-v2-int8",
      dimensions: 384,
      requests: sequence - 1,
      completed: times.length,
      latencyMs: distribution(times),
      cpuMs: Math.round(cpuMs),
      peakRssKiB: rssKiB,
      truncated,
    }),
  };
}
