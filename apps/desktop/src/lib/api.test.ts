import { expect, test } from "bun:test";
import { parseEnvelope } from "./api";

test("API distinguishes empty, invalid and rejected responses", () => {
  expect(parseEnvelope({ ok: true, status: 204 }, "")).toBeUndefined();
  for (const text of ["", "null", "[]", "<html>"]) {
    expect(() => parseEnvelope({ ok: true, status: 200 }, text)).toThrow(
      "Invalid server response"
    );
  }
  expect(() =>
    parseEnvelope({ ok: false, status: 401 }, '{"error":"Expired"}')
  ).toThrow("Expired");
  expect(
    parseEnvelope<boolean>(
      { ok: true, status: 200 },
      '{"success":true,"data":false}'
    )
  ).toBe(false);
});
