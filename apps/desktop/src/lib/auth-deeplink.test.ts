import { afterEach, expect, spyOn, test } from "bun:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer } from "better-auth/plugins";
import { verifyCallback } from "./auth-deeplink";
import { beginIntent, consumeIntent } from "./oauth-intent";
import {
  clearStoredSessionToken,
  getStoredSessionToken,
  storeSessionToken,
} from "./session-token";

afterEach(async () => {
  await clearStoredSessionToken();
});

const network: {
  fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
} = globalThis;
const cookiePattern = /session_token=([^;]+)/;

test("the signed Better Auth session from a callback supersedes the old bearer", async () => {
  const baseURL = "http://localhost:3000";
  const auth = betterAuth({
    secret: crypto.randomUUID(),
    baseURL,
    basePath: "/auth",
    database: memoryAdapter({
      user: [],
      account: [],
      session: [],
      verification: [],
    }),
    emailAndPassword: { enabled: true },
    plugins: [bearer()],
  });
  const res = await auth.handler(
    new Request(`${baseURL}/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Test",
        email: "fixture@example.com",
        password: crypto.randomUUID(),
      }),
    })
  );
  expect(res.ok).toBe(true);
  const signed = decodeURIComponent(
    res.headers.get("set-cookie")?.match(cookiePattern)?.[1] ?? ""
  );
  const storage = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } as unknown as Storage;
  await storeSessionToken("previous");
  const callback = new URL(beginIntent(mockStorage));
  callback.searchParams.set("token", signed);
  expect(consumeIntent(mockStorage, callback.href)).toEqual({ token: signed });
  const request = spyOn(network, "fetch").mockImplementation((_input, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${signed}`);
    expect(init?.credentials).toBe("omit");
    return auth.handler(
      new Request(`${baseURL}/auth/get-session`, { headers })
    );
  });
  try {
    const results: string[] = [];
    await verifyCallback(signed, (result) => results.push(result));
    expect(results).toEqual(["signed-in"]);
    expect(getStoredSessionToken()).toBe(signed);
  } finally {
    request.mockRestore();
  }
});

test("logout while a callback is being verified prevents late sign-in", async () => {
  const response = Promise.withResolvers<Response>();
  const request = spyOn(network, "fetch").mockImplementation(
    () => response.promise
  );
  try {
    const results: string[] = [];
    const verification = verifyCallback("fixture.signature", (result) =>
      results.push(result)
    );
    await clearStoredSessionToken();
    response.resolve(
      Response.json({ user: { id: "1" }, session: { token: "fixture" } })
    );
    await verification;
    expect(getStoredSessionToken()).toBeNull();
    expect(results).toEqual([]);
  } finally {
    request.mockRestore();
  }
});
