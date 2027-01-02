import { expect, test } from "bun:test";
import { createSessionVault } from "./session-vault";

function fixture() {
  const data = new Map<string, string>();
  let secret: string | null = null;
  let locked = false;
  let failures = 0;
  const open = () =>
    createSessionVault({
      origin: "desktop",
      storage: () => ({
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => data.set(key, value),
        removeItem: (key) => data.delete(key),
      }),
      credential: async (op, value) => {
        await Promise.resolve();
        if (locked) {
          throw new Error("Locked");
        }
        if (op !== "read") {
          secret = value ?? null;
        }
        return secret;
      },
      unavailable: () => {
        failures += 1;
      },
    });
  return {
    data,
    open,
    lock: () => {
      locked = true;
    },
    failures: () => failures,
  };
}
test("migration retains only a non-secret marker and rehydrates via the vault", async () => {
  const { data, open } = fixture();
  data.set("larity.session-token", "fixture");
  const vault = open();
  await vault.hydrate();
  expect([...data.values()]).toEqual(["1"]);
  const restarted = open();
  await restarted.hydrate();
  expect(restarted.read()).toBe("fixture");
  await restarted.save(null);
  expect(data.size).toBe(0);
});
test("logout wins against delayed hydration and pending writes", async () => {
  const { data, open } = fixture();
  const vault = open();
  await vault.save("old");
  await Promise.all([vault.hydrate(), vault.save("new"), vault.save(null)]);
  expect(vault.read()).toBeNull();
  expect(data.size).toBe(0);
});
test("locked credential store leaves no plaintext fallback or stale sign-in", async () => {
  const { data, open, lock, failures } = fixture();
  const vault = open();
  await vault.save("old");
  lock();
  await vault.save("new");
  expect(vault.read()).toBe("new");
  expect(data.size).toBe(0);
  expect(failures()).toBe(1);
  const restarted = open();
  await restarted.hydrate();
  expect(restarted.read()).toBeNull();
});
