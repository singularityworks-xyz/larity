import { beforeEach, describe, expect, test } from "bun:test";
import type { TopicState } from "../../topic/types";
import type { Utterance } from "../../transcript/utterances/types";
import type { Tier2Classification } from "../types";
import { SpeakerStateTracker } from "./tracker";

function makeUtterance(sessionId: string, utteranceId: string): Utterance {
  return {
    confidenceScore: 0.9,
    duration: 1,
    mergedCount: 1,
    sessionId,
    speaker: {
      confidence: 0.9,
      diarizationIndices: [0],
      isCurrentUser: false,
      name: "Speaker 1",
      speakerId: "spk_0",
      type: "EXTERNAL",
    },
    startOffset: 0,
    text: "we need to talk about the budget review",
    timestamp: Date.now(),
    utteranceId,
    wordCount: 8,
  };
}

function makeClassification(): Tier2Classification {
  return {
    commitmentType: null,
    confidence: 0.9,
    extractedData: {},
    intent: "general",
    riskSignals: [],
    tone: "neutral",
  };
}

function endOfMeetingAlerts(
  tracker: SpeakerStateTracker,
  sessionId: string
): string[] {
  const utterance = makeUtterance(sessionId, `${sessionId}:0`);
  tracker.ingest(sessionId, utterance, makeClassification());
  return tracker
    .checkAlerts(sessionId, utterance, [], ["Budget review"], true)
    .map((alert) => alert.category);
}

describe("SpeakerStateTracker session-scoped dedupe", () => {
  let tracker: SpeakerStateTracker;
  beforeEach(() => {
    tracker = new SpeakerStateTracker();
  });

  test("same alert fires independently in two sessions", () => {
    expect(endOfMeetingAlerts(tracker, "s1")).toContain("undiscussed_agenda");
    expect(endOfMeetingAlerts(tracker, "s2")).toContain("undiscussed_agenda");
  });

  test("dedupe still holds within a session", () => {
    expect(endOfMeetingAlerts(tracker, "s1")).toContain("undiscussed_agenda");
    expect(endOfMeetingAlerts(tracker, "s1")).not.toContain(
      "undiscussed_agenda"
    );
  });

  test("closeSession clears the session dedupe keys", () => {
    expect(endOfMeetingAlerts(tracker, "s1")).toContain("undiscussed_agenda");
    tracker.closeSession("s1");
    expect(endOfMeetingAlerts(tracker, "s1")).toContain("undiscussed_agenda");
  });
});

function topic(topicId: string, action: boolean): TopicState {
  return {
    topicId,
    centroid: [],
    label: topicId,
    summary: "",
    lastUpdated: 0,
    utteranceCount: 5,
    commitmentsMentioned: [],
    constraintsMentioned: [],
    riskFlags: [],
    completeness: {
      hasOwner: false,
      hasDeadline: false,
      hasExplicitConfirmation: false,
      actionItems: action ? ["Assign the review"] : [],
      hasActionItems: action,
    },
  };
}

test("clarity requires an actual transition away from unfinished work, including revisits", () => {
  const tracker = new SpeakerStateTracker();
  const topics = [
    topic("delivery", true),
    topic("small-talk", false),
    topic("legal", true),
  ];
  const check = (topicId: string, label?: string) => {
    const u = { ...makeUtterance("meeting", topicId), topicId };
    const c = {
      ...makeClassification(),
      topicDelta: label ? { labelHint: label } : undefined,
    };
    tracker.ingest("meeting", u, c);
    return tracker
      .checkAlerts("meeting", u, topics, [], false)
      .map((a) => a.topicId);
  };
  expect(check("small-talk", "Pricing")).toEqual([]);
  expect(check("small-talk", "Reworded title")).toEqual([]);
  expect(check("legal")).toEqual([]);
  expect(check("delivery")).toEqual(["legal"]);
  expect(check("legal")).toEqual(["delivery"]);
  expect(check("delivery")).toEqual([]);
  tracker.closeSession("meeting");
  expect(check("small-talk")).toEqual([]);
});

function participationProbe() {
  const tracker = new SpeakerStateTracker();
  return (seconds: number, words: number, confidence = 1) => {
    const turn = makeUtterance("review", String(seconds));
    turn.timestamp = seconds * 1000;
    turn.speaker.confidence = confidence;
    turn.wordCount = words;
    tracker.ingest("review", turn, makeClassification());
    return tracker
      .checkAlerts("review", turn, [], [], false)
      .map((a) => a.category);
  };
}
test("unidentified system audio cannot establish client disengagement, including after a role assignment", () => {
  const check = participationProbe();
  for (const second of [0, 3, 10, 14, 145, 150]) {
    expect(check(second, 1, 0)).toEqual([]);
  }
  expect(check(155, 1, 1)).toEqual([]);
  for (const second of [160, 164, 167]) {
    expect(check(second, 1)).toEqual([]);
  }
  expect(check(172, 1)).toEqual(["client_disengagement"]);
});
test("yielding the floor and returning with a substantive answer is insufficient evidence of disengagement", () => {
  const check = participationProbe();
  for (const second of [0, 3, 10, 14, 145, 150, 180]) {
    expect(check(second, 24)).toEqual([]);
  }
});
test("a sustained slowdown and shorter answers can still prompt a check-in for a known client", () => {
  const check = participationProbe();
  for (const second of [0, 9, 14, 21, 32, 42]) {
    expect(check(second, 18)).toEqual([]);
  }
  expect(check(106, 2)).toEqual([]);
  expect(check(165, 2)).toEqual(["client_disengagement"]);
});

test("a delivered follow-up prevents a second clarity warning when the topic changes", () => {
  const tracker = new SpeakerStateTracker();
  const topics = [topic("one", true), topic("two", false)];
  const check = (topicId: string) => {
    const u = { ...makeUtterance("s", topicId), topicId };
    tracker.ingest("s", u, makeClassification());
    return tracker.checkAlerts("s", u, topics, [], false);
  };
  check("one");
  tracker.recordClarity("s", "one");
  expect(check("two")).toEqual([]);
});

function afterPromise(dueDate?: string, owner?: string) {
  const tracker = new SpeakerStateTracker();
  const previous = topic("private-topic-id", false);
  previous.label = "Shipment";
  previous.commitmentsMentioned.push({
    id: "c",
    description: "Ship the order",
    dueDate,
    owner,
  });
  const topics = [previous, topic("next", false)];
  function check(topicId: string) {
    const u = { ...makeUtterance("s", topicId), topicId };
    tracker.ingest("s", u, makeClassification());
    return tracker.checkAlerts("s", u, topics, [], false);
  }
  check(previous.topicId);
  return check("next");
}
test("a dated or owned delivery is already an action even when the topic summary lags", () => {
  expect(afterPromise("Friday")).toEqual([]);
  expect(afterPromise(undefined, "Sam")).toEqual([]);
});
test("an unresolved promise needs an owner and date without exposing a topic identifier", () => {
  const warnings = afterPromise();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.message).toContain("owner, deadline");
  expect(warnings[0]?.message).not.toContain("action items");
  expect(warnings[0]?.surfaceReason).not.toContain("private-topic-id");
});

test("semantic clustering alone cannot overrule a grouped clarity decision", () => {
  const tracker = new SpeakerStateTracker({ clarityFromTopicShift: false });
  const topics = [topic("one", true), topic("two", false)];
  for (const topicId of ["one", "two"]) {
    const turn = { ...makeUtterance("s", topicId), topicId };
    tracker.ingest("s", turn, makeClassification());
    expect(tracker.checkAlerts("s", turn, topics, [], false)).toEqual([]);
  }
});
