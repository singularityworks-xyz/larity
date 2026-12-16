import { sleep as bunSleep } from "bun";
import { check } from "../check.js";

const { UtteranceFinalizer } = await import(
  `${process.cwd()}/packages/meeting-mode/src/transcript/utterances/finalizer.ts`
);
const { calculateTextSimilarity } = await import(
  `${process.cwd()}/packages/meeting-mode/src/transcript/speakers/offline-correlation.ts`
);
const row = (id, speaker, text, time, start = 0) => ({
  sessionId: id,
  isFinal: true,
  type: "stt_final",
  channel: speaker >= 1000 ? 1 : 0,
  diarizationIndex: speaker,
  confidence: 1,
  duration: 0.2,
  speechTimestamp: time,
  start,
  ts: Date.now(),
  transcript: text,
});
function recorder(embed, gap) {
  const lines = [];
  const publisher = {
    hset: async () => 1,
    publish: (c, m) => {
      if (c.startsWith("meeting.utterance.")) {
        lines.push(JSON.parse(m).text);
      }
      return 1;
    },
  };
  const finalizer = new UtteranceFinalizer(publisher, {
    mergerPublishGapMs: gap,
    dependencies: {
      embedder: { embed },
      topicManager: {
        assignTopic: async (u) => {
          await u.embeddingPromise;
          return "T";
        },
        closeSession: () => Promise.resolve(),
        applyTier2TopicDelta: () => Promise.resolve(),
        getTopics: () => [],
      },
    },
  });
  return { finalizer, lines };
}
{
  const { finalizer, lines } = recorder(async () => [1], 250);
  const t = Date.now() - 5600;
  const positive = "We can accept the Friday deadline.";
  const negative = "We cannot accept the Friday deadline.";
  await finalizer.process({
    ...row("sequential", 1000, positive, t),
    duration: 1.8,
  });
  await bunSleep(10);
  await finalizer.process({
    ...row("sequential", 0, negative, t + 2400),
    duration: 1.8,
  });
  await finalizer.closeSession("sequential");
  check("negation", lines, [positive, negative], [positive, negative]);
  console.log(
    "sequential turns with 600ms silence and opposing meanings:",
    lines
  );
}
{
  const { finalizer, lines } = recorder(async () => [1], 250);
  const t = Date.now() - 220;
  const positive = "We can accept the Friday deadline.";
  const negative = "We cannot accept the Friday deadline.";
  await finalizer.process(row("echo", 1000, positive, t));
  await finalizer.process(row("echo", 0, negative, t + 225));
  await bunSleep(550);
  check("pending", lines, [positive, negative], [positive, negative]);
  console.log(
    "lexical overlap:",
    calculateTextSimilarity(positive, negative),
    "after both publish deadlines:",
    [...lines]
  );
  await finalizer.closeSession("echo");
  console.log("after close:", lines);
}
{
  const gate = Promise.withResolvers();
  let embeddings = 0;
  const { finalizer, lines } = recorder(async () => {
    if (++embeddings === 1) {
      await gate.promise;
    }
    return [1];
  }, 0);
  const t = Date.now() - 5000;
  const inputs = ["First sentence.", "Second speaker.", "Third sentence."];
  const work = inputs.map((s, i) =>
    finalizer.process(row("queue", i, s, t + i * 500))
  );
  await bunSleep(40);
  console.log(
    "three arrived with first enrichment blocked; embeddings started:",
    embeddings,
    "published:",
    [...lines]
  );
  check("blocked", lines, inputs, inputs);
  gate.resolve();
  await Promise.all(work);
  await finalizer.closeSession("queue");
  console.log("after release:", lines);
}
