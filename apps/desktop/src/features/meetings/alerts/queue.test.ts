import { describe, expect, test } from "bun:test";
import { mapBackendAlertToMeetingAlert } from "./mapper";
import { alertReducer, emptyQueue, queueView } from "./queue";
import type { MeetingAlert } from "./types";

const scope = { sessionId: "s", userId: "ada" };
const rawDate = {
  sessionId: "s",
  type: "alert",
  id: "date",
  category: "self_contradiction",
  severity: "high",
  routing: "personal",
  targetUserId: "ada",
  speaker: { type: "TEAM", userId: "ada", confidence: 1 },
  grouped: true,
};
const rawDiscount = {
  sessionId: "s",
  type: "alert",
  id: "price",
  category: "policy_violation",
  severity: "critical",
  routing: "shared",
  guardrail: {
    id: "approval",
    name: "Discount approval",
    scope: "organization",
    clientId: null,
    ruleType: "CUSTOM",
    severity: "BLOCK",
  },
  grouped: true,
} as const;
function mapped(data: Record<string, unknown>) {
  const alert = mapBackendAlertToMeetingAlert(data, scope);
  if (!alert) {
    throw new Error("fixture was rejected");
  }
  return alert;
}
const add = (alert: MeetingAlert) => ({ type: "add" as const, alert });
describe("recipient-specific alert groups", () => {
  test("an 18% discount leads for both viewers. Only the speaker sees the date and its count", () => {
    for (const userId of ["ada", "ben"]) {
      let state = emptyQueue();
      for (const raw of [rawDate, rawDiscount]) {
        const alert = mapBackendAlertToMeetingAlert(raw, { ...scope, userId });
        if (alert) {
          state = alertReducer(state, add(alert));
        }
      }
      const group = queueView(state);
      expect(group.visibleAlerts.map((a) => a.id)).toEqual(["price"]);
      expect(group.visibleAlerts[0]?.guardrail).toEqual(rawDiscount.guardrail);
      expect(group.pendingCount).toBe(userId === "ada" ? 1 : 0);
      expect(
        queueView(alertReducer(state, { type: "toggle" })).visibleAlerts
      ).toHaveLength(userId === "ada" ? 2 : 1);
      state = alertReducer(state, { type: "retract", id: "price" });
      expect(queueView(state).visibleAlerts.map((a) => a.id)).toEqual(
        userId === "ada" ? ["date"] : []
      );
      expect(state.history.map((a) => a.id)).toEqual(
        userId === "ada" ? ["date"] : []
      );
    }
  });
  test("rejects unowned, ambiguous, cross-session and incorrectly shared private alerts", () => {
    for (const raw of [
      { ...rawDate, targetUserId: null },
      { ...rawDate, routing: "shared" },
      { ...rawDate, speaker: undefined },
      { ...rawDate, sessionId: "b" },
      { ...rawDiscount, sessionId: "other" },
    ]) {
      expect(mapBackendAlertToMeetingAlert(raw, scope)).toBeNull();
    }
  });
  test("severity outranks category. Retractions remain final after long meetings and duplicate deliveries", () => {
    const date = { ...mapped(rawDate), severity: "critical" as const };
    const price = { ...mapped(rawDiscount), severity: "low" as const };
    let state = alertReducer(alertReducer(emptyQueue(), add(price)), add(date));
    expect(queueView(state).visibleAlerts[0]?.id).toBe("date");
    expect(alertReducer(state, add(price))).toBe(state);
    state = alertReducer(state, { type: "retract", id: "date" });
    for (let i = 0; i < 300; i++) {
      state = alertReducer(state, { type: "retract", id: String(i) });
    }
    expect(alertReducer(state, add(date))).toBe(state);
    expect(queueView(state).visibleAlerts[0]?.id).toBe("price");
    state = alertReducer(state, { type: "dismiss", id: "price" });
    expect(queueView(state).visibleAlerts).toEqual([]);
    expect(state.history.map((a) => a.id)).toEqual(["price"]);
    expect(alertReducer(state, add(price))).toBe(state);
  });
});

test("dual urgent mode shows both independent warnings before expansion and promotes the next on dismissal", () => {
  const date = mapped({ ...rawDate, dualUrgent: true });
  const price = mapped({ ...rawDiscount, dualUrgent: true });
  const later = { ...date, id: "other", severity: "medium" as const };
  for (const pair of [
    [date, price],
    [price, date],
  ]) {
    let state = emptyQueue();
    for (const item of [...pair, later]) {
      state = alertReducer(state, add(item));
    }
    const view = queueView(state);
    expect(view.visibleAlerts.map((a) => a.id)).toEqual(["price", "date"]);
    expect(view.pendingCount).toBe(1);
    expect(
      queueView(alertReducer(state, { type: "toggle" })).visibleAlerts
    ).toHaveLength(3);
    state = alertReducer(state, { type: "dismiss", id: "price" });
    expect(queueView(state).visibleAlerts.map((a) => a.id)).toEqual(["date"]);
    state = alertReducer(state, { type: "retract", id: "date" });
    expect(queueView(state).visibleAlerts.map((a) => a.id)).toEqual(["other"]);
  }
});

test("issue updates cannot erase a different rule, a disclosure or a newer withdrawn version", () => {
  const issue = { id: "issue_123456781234567812345678", at: 100, claim: 0 };
  const first = mapped({ ...rawDiscount, issue });
  const other = mapped({
    ...rawDiscount,
    id: "other",
    guardrail: { ...rawDiscount.guardrail, id: "second" },
    issue,
  });
  const newer = mapped({
    ...rawDiscount,
    id: "latest",
    issue: { ...issue, at: 200 },
  });
  let state = alertReducer(emptyQueue(), add(first));
  state = alertReducer(state, add(other));
  state = alertReducer(state, add(newer));
  expect(state.history.map((a) => a.id)).toEqual(["latest", "other"]);
  state = alertReducer(state, { type: "retract", id: first.id });
  expect(state.active.map((a) => a.id)).toEqual(["latest", "other"]);
  state = alertReducer(state, { type: "retract", id: newer.id });
  state = alertReducer(state, add({ ...first, id: "delayed" }));
  expect(state.history.map((a) => a.id)).toEqual(["other"]);
  for (const id of ["one", "two"]) {
    state = alertReducer(
      state,
      add({ ...first, category: "information_risk", id })
    );
  }
  expect(state.history.map((a) => a.id)).toEqual(["two", "one", "other"]);
  expect(
    mapped({ ...rawDate, issue: { ...issue, at: -1 } }).issue
  ).toBeUndefined();
});

test("the first authorized grouped alert pins the layout until the viewer resets", () => {
  for (const flag of [true, false, undefined, "true", 1]) {
    let state = emptyQueue();
    const first = mapped({ ...rawDate, dualUrgent: flag });
    state = alertReducer(state, add(first));
    state = alertReducer(state, { type: "retract", id: first.id });
    for (const raw of [rawDiscount, { ...rawDate, id: "later" }]) {
      state = alertReducer(
        state,
        add(mapped({ ...raw, dualUrgent: flag !== true }))
      );
    }
    for (const chronological of [true, false]) {
      expect(queueView(state, chronological).visibleAlerts).toHaveLength(
        flag === true ? 2 : 1
      );
    }
    state = alertReducer(state, { type: "reset" });
    for (const raw of [rawDate, rawDiscount]) {
      state = alertReducer(
        state,
        add(mapped({ ...raw, dualUrgent: flag !== true }))
      );
    }
    expect(queueView(state).visibleAlerts).toHaveLength(flag === true ? 1 : 2);
  }
});

test("disputed attribution cannot expose a private card or hide an independent shared issue", () => {
  const speaker = { ...rawDate.speaker, nameDisputed: true };
  expect(
    mapBackendAlertToMeetingAlert({ ...rawDate, speaker }, scope)
  ).toBeFalsy();
  expect(mapped({ ...rawDiscount, speaker }).id).toBe("price");
});

test("a replay is admitted only before its original deadline", () => {
  const deadline = Date.now() + 5000;
  const alert = mapped({ ...rawDiscount, replayUntil: deadline });
  expect(alert.replayUntil).toBe(deadline);
  const active = alertReducer(emptyQueue(), { type: "add", alert });
  expect(active.active).toEqual([alert]);
  const expired = { ...alert, replayUntil: Date.now() - 1 };
  expect(
    alertReducer(emptyQueue(), { type: "add", alert: expired }).active
  ).toEqual([]);
});
