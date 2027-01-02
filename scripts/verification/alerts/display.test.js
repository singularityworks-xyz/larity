import { expect, test } from "bun:test";
import { validReasonBox } from "./display.js";

test("reason measurements require positive finite extents and at most one pixel of clipping on either axis", () => {
  const box = {
    width: 140.5,
    height: 36.25,
    visibleWidth: 139.5,
    visibleHeight: 35.25,
  };
  expect(validReasonBox(box)).toBe(true);
  for (const k of Object.keys(box)) {
    for (const v of [
      0,
      -1,
      null,
      undefined,
      "30",
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(validReasonBox({ ...box, [k]: v })).toBe(false);
    }
  }
  for (const patch of [
    { visibleWidth: 139.4 },
    { visibleHeight: 35 },
    { visibleHeight: 37 },
    { visibleWidth: 141 },
    { text: "redacted" },
  ]) {
    expect(validReasonBox({ ...box, ...patch })).toBe(false);
  }
});
