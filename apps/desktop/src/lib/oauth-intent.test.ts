import { expect, test } from "bun:test";
import { beginIntent, consumeIntent } from "./oauth-intent";

test("only the latest login can complete and only once", () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  } as unknown as Storage;
  const token = `${"a".repeat(32)}.signature`;
  const stale = beginIntent(storage);
  const pending = beginIntent(storage);
  const callback = `${pending}&token=${token}`;
  expect(consumeIntent(storage, `${stale}&token=${token}`)).toBeNull();
  expect(
    consumeIntent(storage, callback.replace("larity:", "https:"))
  ).toBeNull();
  expect(consumeIntent(storage, `${callback}&token=duplicate`)).toBeNull();
  expect(
    consumeIntent(storage, callback.replace("://auth", "://name@auth"))
  ).toBeNull();
  expect(consumeIntent(storage, `${callback}#extra`)).toBeNull();
  expect(consumeIntent(storage, callback)).toEqual({ token });
  expect(consumeIntent(storage, callback)).toBeNull();
  const missing = beginIntent(storage);
  expect(consumeIntent(storage, missing)).toEqual({ token: null });
  expect(consumeIntent(storage, missing)).toBeNull();
  const encoded = beginIntent(storage);
  const signed = `${"a".repeat(32)}.ab+/cd=`;
  expect(
    consumeIntent(storage, `${encoded}&token=${encodeURIComponent(signed)}`)
  ).toEqual({ token: signed });
  const expired = beginIntent(storage);
  for (const [key, value] of data) {
    data.set(key, JSON.stringify({ ...JSON.parse(value), expires: 0 }));
  }
  expect(consumeIntent(storage, `${expired}&token=${token}`)).toBeNull();
});
