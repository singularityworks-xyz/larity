import { expect, test } from "bun:test";
import type { Redis } from "ioredis";
import { CommitmentLedger } from "../commitment/ledger";
import { ConstraintLedger } from "./ledger";
import { ConstraintManager } from "./manager";

const scope = { sessionId: "s", meetingId: "m", clientId: "c", orgId: "o" };
const rule = {
  id: "r",
  clientId: "c",
  name: "Terms",
  severity: "BLOCK",
  ruleType: "NDA",
  description: "Never share",
  pattern: null,
  keywords: [],
};
const payload = {
  ...scope,
  version: 1 as const,
  loadedAt: 1,
  clientNameList: [],
  calendarAgendaItems: [],
  keywordBlocklists: [],
  openDecisions: [],
  knownConstraints: [],
  priorCommitments: [],
  activePolicyGuardrails: [rule],
};
function reader(data: unknown) {
  return {
    get: async () => JSON.stringify(data),
    publish: async () => 1,
    set: async () => "OK",
  } as unknown as Redis;
}
test("a moved or incompatible snapshot is ignored by both ledgers", async () => {
  for (const data of [
    null,
    { version: 1, sessionId: "other" },
    { version: 2, sessionId: "s" },
  ]) {
    const row = data && {
      ...data,
      constraints: [
        {
          id: "do-not-load",
          type: "date",
          source: "meeting",
          value: "July 12",
        },
      ],
      commitments: [],
      revisions: [{ utteranceId: "foreign" }],
    };
    const redis = reader(row);
    const constraints = new ConstraintLedger(redis, "s");
    await constraints.hydrateFromSnapshot();
    expect(constraints.getAll()).toHaveLength(0);
    const commitments = new CommitmentLedger(redis, "s");
    await commitments.hydrateFromSnapshot();
    expect(commitments.getRevisions()).toHaveLength(0);
  }
});
test("a mismatched session and disabled or foreign policies never prime the ledger", async () => {
  const manager = new ConstraintManager(reader(null));
  await expect(manager.hydrateSession("different", payload)).rejects.toThrow();
  expect(manager.getLedger("different").getAll()).toHaveLength(0);
  const rules = [
    rule,
    { ...rule, id: "foreign", clientId: "elsewhere", description: "other" },
    { ...rule, id: "off", isActive: false, description: "inactive" },
  ];
  await manager.hydrateSession("s", {
    ...payload,
    activePolicyGuardrails: rules,
  });
  expect(
    manager
      .getLedger("s")
      .getAll()
      .map((c) => c.id)
  ).toEqual(["preloaded-guardrail-r"]);
  await manager.closeAll();
});

test("cached context must match the authoritative tenant, client, meeting and session", async () => {
  const { parseMeetingContext } = await import("./context");
  const encode = JSON.stringify(payload);
  expect(parseMeetingContext(encode, scope)).toEqual(payload);
  for (const key of Object.keys(scope)) {
    expect(() =>
      parseMeetingContext(encode, { ...scope, [key]: "other" })
    ).toThrow();
  }
  for (const input of [
    "null",
    "{",
    "{}",
    JSON.stringify({
      ...payload,
      activePolicyGuardrails: [{ ...rule, clientId: "elsewhere" }],
    }),
  ]) {
    expect(() => parseMeetingContext(input, scope)).toThrow();
  }
});
