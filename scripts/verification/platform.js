import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, sleep, spawnSync } from "bun";
import { config, proxy, render } from "../../infra/platform";

const digest = `sha256:${"a".repeat(64)}`;
const env = {
  CONTROL_DIGEST: digest,
  REALTIME_DIGEST: digest,
  WORKERS_DIGEST: digest,
};
assert.throws(() => render("shared", { ...env, CONTROL_DIGEST: "latest" }));
assert.equal(render("migrate", env).kind, "Job");
assert.throws(() => render("serve", env));
const items = ["shared", "realtime-a", "realtime-b", "realtime-c"].flatMap(
  (action) => {
    const list = render(action, env).items;
    assert.equal(
      list.filter(
        (i) =>
          i.kind === "Deployment" && i.metadata.name.startsWith("realtime-")
      ).length,
      action === "shared" ? 0 : 1
    );
    return list;
  }
);
assert.equal(items.filter((i) => i.kind === "Deployment").length, 6);
const dir = mkdtempSync(join(tmpdir(), "routing-"));
const name = `routing-${crypto.randomUUID()}`;
const servers = [];
const owners = new Map();
function start(index, port = 0) {
  return serve({
    hostname: "127.0.0.1",
    port,
    fetch(req, server) {
      const params = new URL(req.url).searchParams;
      const id = params.get("sessionId");
      if (params.get("ticket") !== "sensitive-test-token") {
        return new Response(null, { status: 401 });
      }
      if (owners.has(id) && owners.get(id) !== index) {
        return new Response(null, { status: 503 });
      }
      if (server.upgrade(req)) {
        return;
      }
      return new Response(null, { status: 400 });
    },
    websocket: {
      open(ws) {
        ws.send(String(index));
      },
      message(ws) {
        ws.close();
      },
    },
  });
}
function docker(...args) {
  const result = spawnSync(["docker", ...args]);
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return result.stdout.toString() + result.stderr.toString();
}
const spare = start(-1);
const port = spare.port;
spare.stop(true);
const url = `127.0.0.1:${port}`;
async function connect(id, user = 0) {
  const ws = new WebSocket(
    `ws://${url}/?sessionId=${id}&userId=${user}&ticket=sensitive-test-token`
  );
  try {
    return await new Promise((resolve, reject) => {
      ws.onmessage = (e) => resolve(Number(e.data));
      ws.onerror = () => reject(new Error("upgrade failed"));
      ws.onclose = () => reject(new Error("closed before confirmation"));
      AbortSignal.timeout(5000).onabort = () => reject(new Error("timeout"));
    });
  } finally {
    ws.close();
  }
}
try {
  let local = config
    .replace("listen 8080", `listen ${url}`)
    .replace("worker_processes auto", "worker_processes 2");
  for (const zone of ["a", "b", "c"]) {
    const server = start(servers.length);
    servers.push(server);
    local = local.replace(`realtime-${zone}:9001`, `127.0.0.1:${server.port}`);
  }
  const file = join(dir, "nginx.conf");
  writeFileSync(file, local);
  docker(
    "run",
    "-d",
    "--name",
    name,
    "--user",
    "101",
    "--network",
    "host",
    "-v",
    `${file}:/etc/nginx/nginx.conf:ro`,
    "--entrypoint",
    "nginx",
    proxy,
    "-g",
    "daemon off;"
  );
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://${url}/health`)
        .then((r) => r.ok)
        .catch(() => false)
    ) {
      break;
    }
    await sleep(50);
  }
  docker("exec", name, "nginx", "-t");
  assert.equal((await fetch(`http://${url}/admin`)).status, 404);
  const ids = Array.from({ length: 100 }, (_, i) => `meeting-${i}`);
  const routes = await Promise.all(ids.map((id) => connect(id)));
  assert.equal(new Set(routes).size, 3);
  const first = routes[0];
  for (const result of await Promise.all(
    ids.slice(0, 15).map((_, i) => connect(ids[0], i))
  )) {
    assert.equal(result, first);
  }
  const failedPort = servers[first].port;
  servers[first].stop(true);
  const moved = await Promise.all(ids.map((id) => connect(id)));
  for (const [i, route] of moved.entries()) {
    assert.notEqual(route, first);
    if (routes[i] !== first) {
      assert.equal(route, routes[i]);
    }
    owners.set(ids[i], route);
  }
  servers[first] = start(first, failedPort);
  assert.deepEqual(await Promise.all(ids.map((id) => connect(id))), moved);
  assert(!docker("logs", name).includes("sensitive-test-token"));
  console.log(
    "100 routes, 15 teammates, one destination removed and restored, existing owners retained"
  );
} finally {
  for (const s of servers) {
    s.stop(true);
  }
  spawnSync(["docker", "rm", "-f", name]);
  rmSync(dir, { recursive: true, force: true });
}

const { AudioStreamingClient } = await import(
  "../../apps/desktop/src/features/meetings/live/capture/audio-streaming"
);
const closed = Promise.withResolvers();
const stalled = serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, instance) {
    if (!instance.upgrade(request)) {
      return new Response(null, { status: 400 });
    }
  },
  websocket: {
    message() {
      // Accept the connection without acknowledging readiness.
    },
    close(_socket, code, reason) {
      closed.resolve({ code, reason });
    },
  },
});
const client = new AudioStreamingClient({
  wsBaseUrl: `ws://127.0.0.1:${stalled.port}`,
  userId: "fixture",
  role: "host",
});
try {
  client.connect("stalled");
  const result = await Promise.race([closed.promise, sleep(8500)]);
  assert.deepEqual(result, { code: 4000, reason: "Audio handshake timed out" });
} finally {
  client.disconnect();
  stalled.stop(true);
}
