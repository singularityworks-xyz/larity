import { check } from "../check.js";

const { persistCommitmentsTx } = await import(
  `${process.cwd()}/apps/workers/src/jobs/summary/persist-records`
);
const { CommitmentLedger } = await import(
  `${process.cwd()}/packages/meeting-mode/src/commitment/ledger`
);
const saved = [],
  snapshot = [];
const ledger = new CommitmentLedger(
  { publish: async () => 0, set: async (key) => snapshot.push(key) },
  "session",
  { snapshotDebounceMs: 1000 }
);
const common = {
  statement: "We can deliver by Friday",
  timestamp: 1,
  utteranceId: "t1",
  speaker: { speakerId: "spk1", userId: "u1", type: "TEAM", name: "Alex" },
  type: "timeline",
  topicId: "delivery",
  embedding: [1, 0],
  extractedData: { deadline: "Friday" },
};
const c = await ledger.insert(common);
const save = async () =>
  persistCommitmentsTx(
    {
      importantPoint: {
        create: ({ data }) => {
          saved.push(data);
          return { id: "db1" };
        },
      },
      $executeRawUnsafe: async () => 1,
    },
    "client",
    "meeting",
    [{ c, embedding: c.embedding }],
    () => null
  );
console.log("initial state", c.status);
await save();
await ledger.updateStatus(c.id, {
  status: "superseded",
  relatedCommitments: ["c2"],
});
console.log("updated state", c.status);
await save();
await ledger.flushPendingSnapshot();
console.log({
  sameData: JSON.stringify(saved[0]) === JSON.stringify(saved[1]),
  saved: saved[0],
  snapshot,
});
check(
  "status",
  JSON.stringify(saved[0]) === JSON.stringify(saved[1]),
  false,
  false
);
