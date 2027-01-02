import { expect, test } from "bun:test";
import type { MeetingTranscript } from "@larity/contracts/transcript";
import { conversation, speechBins, turnAt } from "@larity/contracts/transcript";

function sample(rows: unknown[]) {
  const transcript: MeetingTranscript = {
    content: JSON.stringify(rows),
    createdAt: "",
    duration: 30,
    format: "STRUCTURED",
    id: "sample",
    meetingId: "meeting",
    wordCount: null,
  };
  return conversation(transcript);
}

test("timeline respects speech intervals, silence and the nearest turn in gaps", () => {
  const { turns, duration } = sample([
    { speaker: "B", timestamp: 20, duration: 6, text: "Second turn" },
    { speaker: "A", timestamp: 3, duration: 7, text: "First turn" },
  ]);
  expect(turnAt(turns, 0)?.speaker).toBe("A");
  expect(turnAt(turns, 12)?.speaker).toBe("A");
  expect(turnAt(turns, 18)?.speaker).toBe("B");
  expect(turnAt(turns, 30)?.speaker).toBe("B");
  const bins = speechBins(turns, duration, 30);
  expect(bins[4]?.speaker).toBe("A");
  expect(bins[11]?.activity).toBe(0);
  expect(bins[21]?.speaker).toBe("B");
});

test("overlapping speech returns to the longer turn after an interruption", () => {
  const { turns } = sample([
    { speaker: "A", timestamp: 0, duration: 15, text: "Long turn" },
    { speaker: "B", timestamp: 5, duration: 2, text: "Quick reply" },
  ]);
  expect(turnAt(turns, 6)?.speaker).toBe("B");
  expect(turnAt(turns, 8)?.speaker).toBe("A");
  expect(turnAt([], 0)).toBeUndefined();
});
