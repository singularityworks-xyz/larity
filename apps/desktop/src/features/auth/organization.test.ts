import { expect, test } from "bun:test";
import { organizationSlug, validateOrgInput } from "./organization";

const slugPattern = /^org-[a-f0-9-]+$/;

test("organization setup validates trimmed values before account creation", () => {
  expect(validateOrgInput("create", "  ", "")).toBeTruthy();
  expect(validateOrgInput("create", "a".repeat(256), "")).toBeTruthy();
  expect(validateOrgInput("join", "", " 12345 ")).toBeTruthy();
  expect(validateOrgInput("join", "", "a".repeat(65))).toBeTruthy();
  expect(validateOrgInput("join", "", " 123456 ")).toBeNull();
});
test("organization slugs support accented and non-Latin names", () => {
  expect(organizationSlug("  Café Central  ")).toBe("cafe-central");
  expect(organizationSlug("東京")).toMatch(slugPattern);
});
