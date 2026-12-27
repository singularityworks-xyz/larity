import { expect, test } from "bun:test";
import { contactDirectory } from "../../clients/use-client-members";
import { reviewRestricted } from "../use-meetings";
import { retryReview, reviewAccess, reviewRefresh } from "./access";

test("an ended row requires a positive review grant", () => {
  expect(reviewRestricted({ status: "ENDED", canReview: true })).toBe(false);
  expect(reviewRestricted({ status: "ENDED", canReview: false })).toBe(true);
  expect(reviewRestricted({ status: "ENDED" })).toBe(true);
  expect(reviewRestricted({ status: "LIVE", canReview: false })).toBe(false);
});
test("cached results cannot appear before fresh access or after membership changes", () => {
  const cached = { data: {}, isFetchedAfterMount: false, error: null };
  expect(reviewAccess(cached, null)).toBe("checking");
  const current = { ...cached, isFetchedAfterMount: true };
  expect(reviewAccess(current, null)).toBe("ready");
  for (const status of [401, 403, 404]) {
    const error = { status };
    expect(reviewAccess({ ...current, error }, null)).toBe("unavailable");
    expect(reviewAccess(current, error)).toBe("unavailable");
    expect(retryReview(0, error)).toBe(false);
    expect(reviewRefresh(true, error)).toBe(false);
  }
});
test("transport errors can be retried and settled reviews revalidate less often", () => {
  const error = { status: 503 };
  expect(
    reviewAccess({ isFetchedAfterMount: true, error, data: {} }, null)
  ).toBe("failed");
  expect(retryReview(0, error)).toBe(true);
  expect(retryReview(1, error)).toBe(false);
  expect(reviewRefresh(false, null)).toBe(3000);
  expect(reviewRefresh(true, null)).toBe(30_000);
});

test("contact creation is manager-only and demotion cannot reuse a manager's cached contacts", () => {
  const viewer = { id: "member", orgId: "org" };
  const admin = contactDirectory("client", { ...viewer, role: "ADMIN" });
  const owner = contactDirectory("client", { ...viewer, role: "OWNER" });
  const member = contactDirectory("client", { ...viewer, role: "MEMBER" });
  expect(owner.canManage).toBe(true);
  expect(admin.canManage).toBe(true);
  expect(member.canManage).toBe(false);
  expect(member.query.enabled).toBe(true);
  expect(member.query.queryKey).not.toEqual(admin.query.queryKey);
  expect(member.query.queryKey).not.toEqual(
    contactDirectory("client", { ...viewer, id: "another", role: "MEMBER" })
      .query.queryKey
  );
  expect(contactDirectory("client", undefined).query.enabled).toBe(false);
});
