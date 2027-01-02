import { expect, test } from "bun:test";
import { batchRosters } from "./read-rosters";

test("one burst checks all active rooms once and keeps every role in its own room", async () => {
  const reads: string[][] = [];
  const read = batchRosters((sessions, activeOnly) => {
    expect(activeOnly).toBe(true);
    reads.push(sessions);
    return Promise.resolve(
      sessions
        .filter((id) => id !== "99")
        .reverse()
        .map((id) => ({
          sessionId: id,
          orgId: `org-${id}`,
          roles: {
            viewer: id === "0" ? ("HOST" as const) : ("PARTICIPANT" as const),
          },
        }))
    );
  });
  const ids = Array.from({ length: 100 }, (_, i) => String(i));
  const rows = await Promise.all([...ids, "1"].map((id) => read(id)));
  expect(reads).toEqual([ids]);
  for (const [i, viewers] of rows.entries()) {
    const id = i === 100 ? "1" : String(i);
    expect(viewers).toEqual(
      i === 99
        ? []
        : [
            {
              orgId: `org-${id}`,
              role: i === 0 ? "HOST" : "PARTICIPANT",
              userId: "viewer",
            },
          ]
    );
  }
});
test("speaker assignments stay in their room when shared and personal messages use one roster read", async () => {
  const read = batchRosters(async (ids) =>
    ids.map((sessionId) => ({
      sessionId,
      orgId: "org",
      roles: { peer: "PARTICIPANT" as const },
      speakerMappings: { 1000: sessionId },
    }))
  );
  const [first, second] = await Promise.all([read("first"), read("second")]);
  expect(first?.[0]?.speakerMappings).toEqual({ 1000: "first" });
  expect(second?.[0]?.speakerMappings).toEqual({ 1000: "second" });
});

test("a lookup after dispatch cannot reuse a grant from an outstanding batch", async () => {
  let grant: () => void = () => {
    throw new Error("No first lookup");
  };
  let calls = 0;
  const read = batchRosters(async () => {
    calls++;
    if (calls === 1) {
      await new Promise<void>((resolve) => {
        grant = resolve;
      });
      return [
        {
          sessionId: "r",
          orgId: "o",
          roles: { viewer: "PARTICIPANT" as const },
        },
      ];
    }
    return [];
  });
  const first = read("r");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(await read("r")).toEqual([]);
  grant();
  expect(await first).toHaveLength(1);
  expect(calls).toBe(2);
});
test("a failed bulk lookup rejects every affected room and the next burst retries", async () => {
  let fail = true;
  const read = batchRosters(() =>
    fail ? Promise.reject(new Error("Unavailable")) : Promise.resolve([])
  );
  const results = await Promise.allSettled([read("a"), read("b")]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  fail = false;
  expect(await read("a")).toEqual([]);
});

test("staggered rooms coalesce while reads are occupied and see grants at dispatch after a failed read", async () => {
  const first = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<void>();
  const reads: string[][] = [];
  let revoked = false;
  const read = batchRosters(async (ids) => {
    reads.push(ids);
    const permitted = !revoked;
    if (reads.length === 1) {
      await first.promise;
    }
    if (reads.length === 2) {
      await failed.promise;
    }
    return ids
      .filter((id) => id !== "member" || permitted)
      .map((sessionId) => ({
        sessionId,
        orgId: sessionId,
        roles: { viewer: "PARTICIPANT" as const },
      }));
  });
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const ids = Array.from({ length: 98 }, (_, i) => String(i));
  const requests = [read("member")];
  await tick();
  requests.push(read("blocked"));
  await tick();
  requests.push(...ids.map(read));
  await tick();
  requests.push(read("member"));
  const initial = reads.length;
  const completed = Promise.allSettled(requests);
  revoked = true;
  failed.reject(new Error("temporary database outage"));
  await tick();
  const dispatched = reads.length;
  first.resolve();
  const results = await completed;
  expect(initial).toBe(2);
  expect(dispatched).toBe(3);
  expect(reads[2]).toEqual([...ids, "member"]);
  expect(results[0]).toEqual({
    status: "fulfilled",
    value: [{ orgId: "member", role: "PARTICIPANT", userId: "viewer" }],
  });
  expect(results[1]?.status).toBe("rejected");
  expect(results.at(-1)).toEqual({ status: "fulfilled", value: [] });
  expect(await read("restored")).toHaveLength(1);
});

test("two wedged queries cannot block unrelated room access indefinitely", async () => {
  const blocked = Promise.withResolvers<void>();
  const read = batchRosters(async (ids) => {
    if (!ids.includes("healthy")) {
      await blocked.promise;
    }
    return ids.map((sessionId) => ({
      sessionId,
      orgId: "org",
      roles: { viewer: "HOST" as const },
    }));
  });
  const first = read("slow");
  await new Promise<void>((resolve) => setImmediate(resolve));
  const second = read("stuck");
  await new Promise<void>((resolve) => setImmediate(resolve));
  const fresh = read("healthy");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      fresh,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 250);
      }),
    ]);
    expect(result).toEqual([{ orgId: "org", role: "HOST", userId: "viewer" }]);
  } finally {
    clearTimeout(timer);
    blocked.resolve();
    await Promise.all([first, second, fresh]);
  }
});
