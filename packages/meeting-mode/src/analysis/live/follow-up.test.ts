import { expect, test } from "bun:test";
import { claimSpans } from "./claims";
import { followUpCandidate } from "./follow-up";

const recent = (...lines: string[]) =>
  lines.map((text, i) => ({
    text,
    duration: 3,
    timestamp: 1000 * i,
    topicId: `q${i}`,
  }));
function check(current: string, ...history: string[]) {
  return followUpCandidate(claimSpans(current), recent(...history));
}
test("a deferral can be the point where an unresolved action needs ownership", () => {
  for (const phrase of [
    "We should take the release notes offline.",
    "Let's revisit the vendor contract separately.",
    "That is something we should discuss in a separate meeting.",
    "We ought to circle back on the installation later.",
  ]) {
    expect(check(phrase)).toMatchObject({ ref: 0, claim: 0 });
  }
  expect(check("Thanks. Let's follow up on the backlog later.")).toMatchObject({
    ref: 0,
    claim: 1,
  });
});

test("an actual handoff can leave work unresolved across sentence boundaries", () => {
  const todo = "We need to fix the missing operational checks.";
  expect(
    check(
      "Over to you, Jo.",
      "Welcome.",
      todo,
      "So the chart will include those figures."
    )
  ).toMatchObject({ ref: 2, topicId: "q1" });
  expect(check("Moving on to procurement.", todo)).toMatchObject({ ref: 1 });
  expect(check("We have a lot more to cover.", todo)).toBeUndefined();
  expect(
    check("Over to the next speaker.", "Thanks for sharing.")
  ).toBeUndefined();
  expect(
    check(
      "Let's move on.",
      todo,
      "I'll own the changes and update everyone next week."
    )
  ).toBeUndefined();
  expect(
    check("Let's move on.", todo, "Those checks have already been fixed.")
  ).toBeUndefined();
  expect(
    check("Back to you.", todo, "one", "two", "three", "four")
  ).toBeUndefined();
});

test("do not warn on negation, explanation, explicit scheduling, hypothetical work or named owners", () => {
  for (const phrase of [
    "I will follow up with a separate quote later.",
    "We don't need to talk about the incident separately.",
    "We should not take this offline.",
    "Let's discuss the renewal separately on Tuesday.",
    "We should not discuss this until later.",
    "Let's take the payment offline. Rob will send a calendar invite.",
    "If we took the pricing discussion offline, what would that achieve?",
    "We discussed our separate projects earlier.",
    "Could we take this offline?",
    "There may be more work to do.",
    "The operations team is already working on the lag.",
    "Let's make the change instead.",
  ]) {
    expect(check(phrase)).toBeUndefined();
  }
});

test("completed work between a proposal and the floor transfer cancels the cue", () => {
  const action = "We need to update the reporting measures.";
  for (const reply of [
    "The change was completed yesterday.",
    "That issue is now closed.",
    "We've already resolved it.",
  ]) {
    expect(check("Over to you.", action, reply)).toBeUndefined();
  }
  for (const reply of [
    "The change is not completed.",
    "Is that issue closed?",
    "If it is completed, we can leave.",
  ]) {
    expect(check("Over to you.", action, reply)).toBeDefined();
  }
});

test("an explicitly owned or scheduled separate discussion is not a new assignment gap", () => {
  expect(
    check(
      "We should talk about it separately.",
      "I will own that separate discussion and have booked it for tomorrow."
    )
  ).toBeUndefined();
  expect(
    check("We should talk about it separately.", "I will deploy tomorrow.")
  ).toBeDefined();
});
test("an implied object can refer back to an assigned discussion, but a new subject cannot", () => {
  const previous = "I'll organize the follow-up tomorrow.";
  expect(
    check(
      "There is still an issue that we should discuss separately.",
      previous
    )
  ).toBeUndefined();
  expect(
    check("We should discuss invoices separately.", previous)
  ).toBeDefined();
});
