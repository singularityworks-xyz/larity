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
