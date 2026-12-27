import { expect, test } from "bun:test";
import { getMetricsSnapshot } from "../metrics";
import { SignalJournal } from "./signal-journal";

const turn = {
  sessionId: "live-test",
  utteranceId: "live-test:0",
  text: "not retained",
  embedding: [1],
};
const pending = {
  delivered: false,
  category: "tone_warning",
  key: "live-test:tone_warning:spk_0",
  targetUserId: "ada",
} as const;

test("a bounded handoff retains no utterance content and reports overflow after storage recovers", async () => {
  let ready = false;
  const restored: string[] = [];
  const journal = new SignalJournal((source, id) => {
    if (!ready) {
      return Promise.reject(new Error("store down"));
    }
    expect(Object.keys(source).sort()).toEqual(["sessionId", "utteranceId"]);
    restored.push(id);
    return Promise.resolve(true);
  }, new AbortController().signal);
  const failures = () =>
    getMetricsSnapshot().counters["pipeline.speaker_signal_unrecorded_total"] ??
    0;
  const prior = failures();
  for (let n = 0; n < 129; n++) {
    await expect(journal.save(turn, String(n), pending)).rejects.toThrow(
      "store down"
    );
  }
  ready = true;
  await journal.flush();
  expect(restored).toHaveLength(128);
  journal.report();
  journal.report();
  expect(failures() - prior).toBe(1);
});
test("concurrent idle checks share a write and an ownership rejection never requeues it", async () => {
  const ready = Promise.withResolvers<boolean>();
  let attempts = 0;
  const journal = new SignalJournal(() => {
    if (++attempts <= 2) {
      return Promise.reject(new Error("store down"));
    }
    return ready.promise;
  }, new AbortController().signal);
  await expect(journal.save(turn, "notice", pending)).rejects.toThrow(
    "store down"
  );
  const flushed = Promise.all([journal.flush(), journal.flush()]);
  ready.resolve(false);
  await flushed;
  await journal.flush();
  expect(attempts).toBe(3);
});
test("aborted owners never retry a write on a later idle callback", async () => {
  const owner = new AbortController();
  let writes = 0;
  const journal = new SignalJournal(() => {
    writes++;
    return Promise.reject(new Error("store down"));
  }, owner.signal);
  await expect(journal.save(turn, "notice", pending)).rejects.toThrow(
    "store down"
  );
  owner.abort();
  await journal.flush();
  expect(writes).toBe(2);
});
