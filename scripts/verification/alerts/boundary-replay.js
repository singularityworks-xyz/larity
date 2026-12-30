import assert from "node:assert/strict";
import { mapBackendAlertToMeetingAlert } from "../../../apps/desktop/src/features/meetings/alerts/mapper";
import {
  alertReducer,
  emptyQueue,
  queueView,
} from "../../../apps/desktop/src/features/meetings/alerts/queue";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import { context } from "../../../packages/meeting-mode/src/analysis/live/live-decision.fixture";
import { buildAlertFromTier4Response } from "../../../packages/meeting-mode/src/analysis/tiers/tier4/tier4-alert";
import { assembleTier4Context } from "../../../packages/meeting-mode/src/analysis/tiers/tier4/tier4-context";
import { UtteranceFinalizer } from "../../../packages/meeting-mode/src/transcript/utterances/finalizer";
import { amountEvidence } from "./amount-audit.js";

// Replay the STT boundary without sockets, provider credentials or wall-time
// pacing. A corrected record can change words only. Speaker assignments,
// capture offsets and arrival order are shared by both arms.
async function finalize(input, corrected) {
  const turns = [];
  const finalizer = new UtteranceFinalizer(
    {
      publish: () => Promise.resolve(1),
      hset: () => Promise.resolve(0),
    },
    {
      adaptive: false,
      prefetchEmbedding: false,
      mergerGroupingMs: input.gapMs ?? 500,
      dependencies: {
        embedder: { embed: () => Promise.resolve([]) },
        topicManager: {
          assignTopic: () => Promise.resolve("replay"),
          applyTier2TopicDelta: () => Promise.resolve(),
          closeSession: () => Promise.resolve(),
          getTopics: () => [],
        },
      },
    }
  );
  finalizer.registerSpeakerIdentifier(input.sessionId, {
    identifySpeakerForFinal(index) {
      const speaker = input.speakers[index];
      assert(
        speaker?.diarizationIndices.includes(index),
        "Missing speaker assignment"
      );
      return speaker;
    },
  });
  finalizer.onUtterancePublished((turn) => {
    turns.push(turn);
    return Promise.resolve();
  });
  const anchor = Date.now();
  try {
    for (const { result, evidence, corrected: replacement } of input.finals) {
      assert(
        result.sessionId === input.sessionId &&
          result.isFinal &&
          result.type === "stt_final",
        "Expected a final from this meeting"
      );
      assert(
        Number.isFinite(result.start) &&
          result.start >= 0 &&
          Number.isFinite(result.duration) &&
          result.duration >= 0
      );
      const edit = corrected ? replacement : undefined;
      if (edit) {
        assert(typeof edit.transcript === "string" && edit.transcript.trim());
      }
      await finalizer.process(
        {
          ...result,
          transcript: edit?.transcript ?? result.transcript,
          speechTimestamp: anchor + result.start * 1000,
        },
        edit ? edit.evidence : evidence
      );
    }
  } finally {
    await finalizer.closeSession(input.sessionId);
  }
  return turns;
}

function decisionContext(item, history, rules) {
  const empty = context();
  return assembleTier4Context({
    utterance: item,
    recentUtterances: history,
    allCommitments: [],
    allConstraints: rules,
    grouped: true,
    payload: null,
    topicSummary: "",
    tier1: empty.tier1Result,
    tier2: empty.tier2Classification,
    tier3: { memoryMatches: [], ledgerMatches: [] },
  });
}

async function evaluate(input, turns) {
  const history = new Map();
  const alerts = [],
    evaluations = [];
  assert.equal(
    typeof input.invoke,
    "function",
    "Offline replay requires recorded or injected decisions"
  );
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    paired: input.paired ?? true,
    provider: "meta",
    invoke: input.invoke,
  });
  for (const turn of turns) {
    assert.equal(turn.sessionId, input.sessionId);
    const existing = history.get(turn.utteranceId);
    if (existing) {
      assert(
        (turn.revision ?? 0) > (existing.revision ?? 0),
        "Stale turn revision"
      );
    }
    const earlier = [...history.values()].filter(
      (t) => t.timestamp <= turn.timestamp && t.utteranceId !== turn.utteranceId
    );
    const ctx = decisionContext(turn, earlier, input.rules ?? []);
    const result = await analyzer.analyze(
      ctx,
      { speaker: turn.speaker, utterance: turn.text, recentSameSpeaker: [] },
      new AbortController().signal
    );
    evaluations.push({
      id: turn.utteranceId,
      revision: turn.revision,
      amountEvidence: amountEvidence(turn),
      incomplete: !!result.incomplete || !result.responses,
      history: earlier.map((t) => t.utteranceId),
    });
    for (const response of result.responses ?? []) {
      const alert = buildAlertFromTier4Response({
        response,
        speaker: turn.speaker,
        triggerUtteranceId: turn.utteranceId,
      });
      if (alert) {
        alerts.push({
          ...alert,
          sessionId: turn.sessionId,
          type: "alert",
          grouped: true,
        });
      }
    }
    history.set(turn.utteranceId, turn);
  }
  return { evaluations, alerts };
}

function recipientView(input, userId, events) {
  let queue = emptyQueue();
  for (const event of events) {
    if (event.sessionId !== input.sessionId) {
      continue;
    }
    if (event.type === "alert_retracted") {
      if (event.targetUserId && event.targetUserId !== userId) {
        continue;
      }
      queue = alertReducer(queue, { type: "retract", id: event.id });
    } else {
      assert.equal(event.type, "alert");
      const alert = mapBackendAlertToMeetingAlert(
        { ...event, dualUrgent: input.dualUrgent },
        {
          sessionId: input.sessionId,
          userId,
        }
      );
      if (alert) {
        queue = alertReducer(queue, { type: "add", alert });
      }
    }
  }
  const view = queueView(queue);
  return {
    userId,
    queued: queue.history.map((a) => a.id),
    selected: view.visibleAlerts.map((a) => a.id),
    pending: view.pendingCount,
  };
}

export async function replayBoundary(input) {
  assert(["finals", "corrected", "claims", "events"].includes(input.stage));
  assert(input.sessionId && input.viewers.length > 0);
  const { evaluations, alerts } =
    input.stage === "events"
      ? { evaluations: [], alerts: input.events }
      : await evaluate(
          input,
          input.stage === "claims"
            ? input.turns
            : await finalize(input, input.stage === "corrected")
        );
  return {
    stage: input.stage,
    releaseEvidence: false,
    evaluations,
    alerts,
    views: input.viewers.map((id) => recipientView(input, id, alerts)),
  };
}
