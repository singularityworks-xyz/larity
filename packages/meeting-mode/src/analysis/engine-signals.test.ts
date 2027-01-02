import { expect, mock, test } from "bun:test";
import {
  analysis,
  deferred,
  fixture,
  until,
  utterance,
} from "./engine-live.fixture";
import type { AnalysisStore, StoredAnalysis } from "./live/checkpoints";
import { reviewFindings } from "./live/review";
import { settleAnalysis } from "./live/sealed";
import { getMetricsSnapshot } from "./metrics";

const room = "live-test";
function journal() {
  const rows = new Map<string, StoredAnalysis>();
  const store: AnalysisStore = {
    load: () => Promise.resolve([...rows.values()]),
    save: (turn, checkpoint) => {
      const signals = rows.get(turn.utteranceId)?.checkpoint.signals;
      rows.set(turn.utteranceId, {
        utterance: turn,
        checkpoint: { ...checkpoint, signals },
      });
      return Promise.resolve(true);
    },
    saveSignal: (turn, id, item) => {
      const row = rows.get(turn.utteranceId);
      if (!row) {
        return Promise.resolve(false);
      }
      row.checkpoint.signals = { ...row.checkpoint.signals, [id]: item };
      rows.set(turn.utteranceId, row);
      return Promise.resolve(true);
    },
  };
  function review(viewer: string) {
    return reviewFindings(
      [...rows.values()].map(({ utterance: turn, checkpoint }) => ({
        turnId: turn.utteranceId,
        analysis: checkpoint,
        offsetSamples: BigInt(turn.timestamp * 16),
        speaker: turn.speaker,
        channel: 0,
      })),
      viewer
    );
  }
  return { store, rows, review };
}

function setup(
  storage: AnalysisStore,
  fail: (kind: string) => boolean,
  agenda: string[] = []
) {
  let n = 0;
  const analyze = mock(() =>
    Promise.resolve({
      ...analysis(),
      response: null,
      responses: [],
      classification: null,
    })
  );
  const f = fixture(
    { grouped: true, requiresClassification: true, analyze },
    {
      analysisStore: storage,
      agenda,
      liveTier2Enricher: {
        enrich: () => {
          const classification = analysis().classification;
          if (!classification) {
            throw new Error("missing classification");
          }
          const tone =
            (["neutral", "defensive", "aggressive"] as const)[n++] ??
            "aggressive";
          return Promise.resolve({
            classification: { ...classification, tone },
            usage: [],
          });
        },
      },
      onPublish: (alert) =>
        fail(alert.category)
          ? Promise.reject(new Error("lost receipt"))
          : Promise.resolve(),
    }
  );
  async function speak(start: number, count: number) {
    for (let i = 0; i < count; i++) {
      f.engine.evaluateUtteranceQueued(utterance(start + i));
      await f.engine.waitForIdle(room);
    }
    await f.engine.drain(room);
    await f.engine.drain(room);
  }
  return { ...f, analyze, speak };
}

test("retry tone and closing agenda once with the original ID, without another decision", async () => {
  const { store, review, rows } = journal();
  const heard = new Set<string>();
  const f = setup(
    store,
    (kind) => {
      if (heard.has(kind)) {
        return false;
      }
      heard.add(kind);
      return true;
    },
    ["Renewal"]
  );
  try {
    await f.speak(0, 3);
    expect(f.analyze).toHaveBeenCalledTimes(3);
    expect(f.alerts.map((a) => [a.category, a.targetUserId])).toEqual([
      ["tone_warning", "ada"],
      ["tone_warning", "ada"],
      ["undiscussed_agenda", undefined],
      ["undiscussed_agenda", undefined],
    ]);
    expect(new Set(f.alerts.map((a) => a.id)).size).toBe(2);
    expect(
      Object.values(rows.get("live-test:2")?.checkpoint.signals ?? {}).filter(
        (s) => s.delivered
      )
    ).toHaveLength(2);
    expect(review("ada").incomplete).toBe(false);
  } finally {
    f.engine.closeAll();
  }
  const next = setup(store, () => false, ["Renewal"]);
  try {
    await next.engine.resumeAnalysis(room);
    await next.speak(3, 3);
    expect(next.alerts).toHaveLength(0);
  } finally {
    next.engine.closeAll();
  }
});

test("a missing tone receipt stays incomplete only for its private owner", async () => {
  const { store, review } = journal();
  const f = setup(store, () => true);
  try {
    await f.speak(0, 4);
    expect(review("ada").incomplete).toBe(true);
    expect(review("other")).toEqual({ incomplete: false, findings: [] });
    expect(f.alerts.map((a) => a.targetUserId)).toEqual(["ada", "ada"]);
  } finally {
    f.engine.closeAll();
  }
});

test("a fenced recording owner cannot send the closing agenda warning", async () => {
  const { store } = journal();
  store.saveSignal = () => Promise.resolve(false);
  const f = setup(store, () => false, ["Renewal"]);
  try {
    await f.speak(0, 1);
    expect(f.alerts).toHaveLength(0);
  } finally {
    f.engine.closeAll();
  }
});

test("a lost lease during a failed publish stops the retry and retains the pending receipt", async () => {
  const { store, review } = journal();
  const f = setup(store, () => {
    f.engine.closeSession(room);
    return true;
  }, ["Renewal"]);
  try {
    await f.speak(0, 1);
    expect(f.alerts).toHaveLength(1);
    expect(review("other").incomplete).toBe(true);
  } finally {
    f.engine.closeAll();
  }
});

test("a transient receipt write never republishes an acknowledged warning", async () => {
  const { store, review } = journal();
  const save = store.saveSignal;
  if (!save) {
    throw new Error("missing signal store");
  }
  let attempts = 0;
  store.saveSignal = (turn, id, item) => {
    if (item.delivered && ++attempts === 1) {
      return Promise.reject(new Error("retry receipt only"));
    }
    return save(turn, id, item);
  };
  const f = setup(store, () => false, ["Renewal"]);
  try {
    await f.speak(0, 1);
    expect(f.alerts).toHaveLength(1);
    expect(attempts).toBe(2);
    expect(review("other").incomplete).toBe(false);
  } finally {
    f.engine.closeAll();
  }
});

function interruptedJournal() {
  const state = journal();
  const save = state.store.saveSignal;
  if (!save) {
    throw new Error("Missing signal store");
  }
  const attempts: string[] = [];
  state.store.saveSignal = (turn, id, signal) => {
    attempts.push(id);
    if (attempts.length <= 2) {
      return Promise.reject(new Error("write interrupted"));
    }
    return save(turn, id, signal);
  };
  return { ...state, attempts };
}

test("one drain journals a missed closing signal even after the decision has settled", async () => {
  const { store, review, rows, attempts } = interruptedJournal();
  const f = setup(store, () => false, ["Renewal"]);
  try {
    f.engine.evaluateUtteranceQueued(utterance(0));
    await f.engine.drain(room);
    expect(attempts).toHaveLength(3);
    expect(new Set(attempts).size).toBe(1);
    expect(f.alerts).toHaveLength(0);
    expect(review("other").incomplete).toBe(true);
    const closed = await settleAnalysis({
      rows: Array.from(rows.values()),
      scope: { sessionId: room, meetingId: "m", orgId: "o", clientId: "c" },
      payload: null,
      analyzer: { grouped: true, analyze: f.analyze },
      signal: new AbortController().signal,
      save: store.save,
    });
    expect(closed).toMatchObject({ unresolved: 1, pending: 0 });
    expect(f.analyze).toHaveBeenCalledTimes(1);
  } finally {
    f.engine.closeAll();
  }
});

test("a missed tone prewrite retries only metadata at idle and remains private across restart", async () => {
  const { store, review, attempts } = interruptedJournal();
  const f = setup(store, () => false);
  try {
    for (let i = 0; i < 3; i++) {
      f.engine.evaluateUtteranceQueued(utterance(i));
      await f.engine.waitForIdle(room);
    }
    expect(attempts).toHaveLength(3);
    expect(f.alerts).toHaveLength(0);
    expect(review("ada").incomplete).toBe(true);
    expect(review("other").incomplete).toBe(false);
  } finally {
    f.engine.closeAll();
  }
  const next = setup(store, () => false);
  try {
    await next.engine.resumeAnalysis(room);
    await next.speak(3, 3);
    expect(next.alerts).toHaveLength(0);
    expect(next.analyze).toHaveBeenCalledTimes(3);
    expect(attempts).toHaveLength(3);
  } finally {
    next.engine.closeAll();
  }
});

test("failed acknowledgements never requeue a pending reservation", async () => {
  const { store, review } = journal();
  const save = store.saveSignal;
  if (!save) {
    throw new Error("Missing signal store");
  }
  const attempts: boolean[] = [];
  store.saveSignal = (turn, id, item) => {
    attempts.push(item.delivered);
    return item.delivered
      ? Promise.reject(new Error("receipt interrupted"))
      : save(turn, id, item);
  };
  const f = setup(store, () => false, ["Renewal"]);
  try {
    await f.speak(0, 1);
    expect(f.alerts).toHaveLength(1);
    expect(attempts).toEqual([false, true, true]);
    expect(review("other").incomplete).toBe(true);
  } finally {
    f.engine.closeAll();
  }
});

test("persistent storage failure reports the missed handoff once without blocking finalization", async () => {
  const { store } = journal();
  store.saveSignal = () => Promise.reject(new Error("still unavailable"));
  const failures = () =>
    getMetricsSnapshot().counters["pipeline.speaker_signal_unrecorded_total"] ??
    0;
  const before = failures();
  const f = setup(store, () => false, ["Renewal"]);
  try {
    await f.speak(0, 1);
    expect(f.alerts).toHaveLength(0);
    expect(failures() - before).toBe(1);
  } finally {
    f.engine.closeAll();
  }
  expect(failures() - before).toBe(1);
});

test("a stuck closing write cannot fence the next owner or publish a late agenda", async () => {
  const { store } = journal();
  const save = store.saveSignal;
  if (!save) {
    throw new Error("Missing signal store");
  }
  const first = deferred<boolean>();
  let blocked = false;
  store.saveSignal = (source, id, notice) => {
    if (!blocked) {
      blocked = true;
      return first.promise;
    }
    return save(source, id, notice);
  };
  const f = setup(store, () => false, ["Renewal"]);
  try {
    f.engine.evaluateUtteranceQueued(utterance(0));
    const closing = f.engine.drain(room);
    await until(() => blocked);
    f.engine.closeSession(room);
    f.engine.evaluateUtteranceQueued(utterance(1));
    await f.engine.waitForIdle(room);
    await closing;
    first.resolve(true);
    await f.engine.drain(room);
    expect(f.alerts.map((a) => a.triggerUtteranceId)).toEqual([`${room}:1`]);
  } finally {
    first.resolve(true);
    f.engine.closeAll();
  }
});
