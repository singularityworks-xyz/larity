import { expect, test } from "bun:test";
import {
  addSuggestion,
  participantName,
  readSuggestion,
  unidentifiedReminder,
  withoutConfirmed,
} from "./speaker-display";

const raw = {
  sessionId: "s",
  deepgramIndex: "1000",
  name: "Ari Lee",
  clientMemberId: "member",
};
const unknown = {
  id: "spk_1000",
  type: "EXTERNAL" as const,
  name: "Speaker 1",
  isHost: false,
  isSelf: false,
  confidence: 0,
  isConnected: true,
};
test("a confirmed name supersedes a local selection even if another viewer corrects it", () => {
  expect(participantName(unknown, "Ari Lee")).toBe("Ari Lee");
  expect(
    participantName({ ...unknown, confidence: 1, name: "Jo Hart" }, "Ari Lee")
  ).toBe("Jo Hart");
  expect(participantName(unknown, undefined)).toBe("Speaker 1");
});
test("the overlay and meeting use the same scoped label and dismiss only the right confirmed suggestion", () => {
  const guess = readSuggestion(raw, "s");
  if (!guess) {
    throw new Error("missing suggestion");
  }
  expect(guess.question).toBe("Is Speaker 1 Ari Lee?");
  expect(guess.question).not.toContain("member");
  const first = addSuggestion([], guess);
  expect(addSuggestion(first, guess)).toEqual(first);
  expect(withoutConfirmed(first, unknown)).toEqual(first);
  expect(
    withoutConfirmed(first, { ...unknown, id: "spk_1001", confidence: 1 })
  ).toEqual(first);
  expect(withoutConfirmed(first, { ...unknown, confidence: 1 })).toHaveLength(
    0
  );
  expect(readSuggestion(raw, "other")).toBeNull();
  expect(readSuggestion({ ...raw, name: "" }, "s")).toBeNull();
  expect(readSuggestion({ ...raw, deepgramIndex: "1999" }, "s")).toBeNull();
});
test("one low-priority host reminder covers the group after ten minutes if a client directory exists", () => {
  const turns = Array.from({ length: 10 }, (_, i) => ({
    ...unknown,
    id: `spk_${String(1000 + i)}`,
  }));
  const inputs = {
    sessionId: "s",
    isHost: true,
    rosterSize: 12,
    participants: turns,
    startedAt: 0,
    now: 600_000,
  };
  const alert = unidentifiedReminder(inputs);
  expect(alert).toMatchObject({
    routing: "personal",
    severity: "low",
    isShared: false,
    category: "unidentified_speaker",
  });
  expect(alert?.message).toContain("10");
  expect(unidentifiedReminder({ ...inputs, now: 650_000 })?.id).toBe(alert?.id);
  for (const patch of [
    { now: 599_999 },
    { isHost: false },
    { rosterSize: 0 },
    { participants: [{ ...unknown, confidence: 1 }] },
    { participants: [{ ...unknown, id: "spk_1999" }] },
  ]) {
    expect(unidentifiedReminder({ ...inputs, ...patch })).toBeNull();
  }
});
