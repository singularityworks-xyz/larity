import { afterEach, beforeEach, expect, it } from "bun:test";
import { queryClient, viewerQuery } from "./query";
import { clearStoredSessionToken, storeSessionToken } from "./session-token";

const key = ["meeting-transcript", "meeting"];
const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    get() {
      throw new Error("Unavailable in this window");
    },
    configurable: true,
  });
});
afterEach(() => {
  queryClient.clear();
  if (storage) {
    Object.defineProperty(globalThis, "localStorage", storage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

it("removes cached transcripts and cancels pending queries even when local storage is unavailable", async () => {
  queryClient.setQueryData(key, "sensitive");
  const pending = ["meeting-insights", "meeting"];
  let finish: (answer: string) => void = () => {
    throw new Error("Pending fetch did not start");
  };
  const data = queryClient
    .fetchQuery({
      queryKey: pending,
      queryFn: () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    })
    .catch(() => null);
  clearStoredSessionToken();
  finish("sensitive");
  await data;
  expect(queryClient.getQueryData(key)).toBeUndefined();
  expect(queryClient.getQueryData(pending)).toBeUndefined();
});

it("drops older results even when storing a replacement token fails", () => {
  queryClient.setQueryData(key, "sensitive");
  storeSessionToken("test-only-token");
  expect(queryClient.getQueryData(key)).toBeUndefined();
  clearStoredSessionToken();
});
it("isolates viewers and organizations without breaking prefix invalidation", async () => {
  const viewer = { id: "a", orgId: "org" };
  const own = viewerQuery(key, viewer);
  queryClient.setQueryData(own.queryKey, "sensitive");
  for (const user of [
    undefined,
    { ...viewer, id: "b" },
    { ...viewer, orgId: "other" },
  ]) {
    const scoped = viewerQuery(key, user);
    expect(queryClient.getQueryData(scoped.queryKey)).toBeUndefined();
    expect(scoped.enabled).toBe(Boolean(user));
  }
  expect(viewerQuery(key, viewer, false).enabled).toBe(false);
  await queryClient.invalidateQueries({ queryKey: key });
  expect(queryClient.getQueryState(own.queryKey)?.isInvalidated).toBe(true);
});
