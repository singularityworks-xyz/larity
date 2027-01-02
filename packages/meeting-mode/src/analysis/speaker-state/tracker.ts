import type { TopicState } from "../../topic/types";
import type { Utterance } from "../../transcript/utterances/types";
import type { Tier2Classification } from "../types";
import { checkUndiscussedAgenda } from "./agenda-checker";
import { checkMissingClarity } from "./clarity-checker";
import { detectDisengagement } from "./engagement-detector";
import { attributable } from "./identity";
import { analyzeToneTrajectory } from "./tone-analyzer";
import type {
  AgendaCheckInput,
  ClarityCheckInput,
  SpeakerState,
  SpeakerStateAlert,
  SpeakerStateSummary,
  SpeakerStateTrackerConfig,
} from "./types";
import { DEFAULT_SPEAKER_STATE_CONFIG } from "./types";

type ObservedTone = Pick<Tier2Classification, "tone" | "confidence">;

type TrackedAlert = SpeakerStateAlert & { key: string };

export class SpeakerStateTracker {
  private readonly sessions = new Map<string, Map<string, SpeakerState>>();
  private readonly config: SpeakerStateTrackerConfig;
  private readonly lastTopics = new Map<string, string>();
  private readonly firedAlerts = new Set<string>();

  constructor(config?: Partial<SpeakerStateTrackerConfig>) {
    this.config = { ...DEFAULT_SPEAKER_STATE_CONFIG, ...config };
  }

  ingest(
    sessionId: string,
    utterance: Utterance,
    tier2Classification: ObservedTone = { tone: "neutral", confidence: 0 }
  ): void {
    const sessionStates = this.getOrCreateSession(sessionId);
    const { speaker } = utterance;
    let state = sessionStates.get(speaker.speakerId);

    // A remote channel can be unidentified for many turns before a user
    // assigns a role. Prior anonymous speech cannot establish a trajectory.
    if (
      !state ||
      state.speaker.type !== speaker.type ||
      state.speaker.userId !== speaker.userId ||
      attributable(state.speaker) !== attributable(speaker)
    ) {
      state = {
        speakerId: speaker.speakerId,
        speaker: { ...speaker },
        toneHistory: [],
        avgResponseLength: utterance.wordCount,
        responseFrequency: 0,
        lastSpoke: utterance.timestamp,
        toneTrajectory: "stable",
        engagementLevel: "active",
        utteranceCount: 0,
        totalWords: 0,
        sessionStart: utterance.timestamp,
      };
      sessionStates.set(speaker.speakerId, state);
    }

    if (!recordTurn(state, utterance, tier2Classification)) {
      return;
    }
    state.avgResponseLength = state.totalWords / state.utteranceCount;

    const sessionDurationMin = (state.lastSpoke - state.sessionStart) / 60_000;
    state.responseFrequency =
      sessionDurationMin > 0 ? state.utteranceCount / sessionDurationMin : 0;

    if (state.toneHistory.length > 200) {
      state.toneHistory = state.toneHistory.slice(-100);
    }

    const toneResult = analyzeToneTrajectory(state, this.config);
    state.toneTrajectory = toneResult.trajectory;

    const engagementResult = detectDisengagement(state, this.config);
    state.engagementLevel = engagementResult.level;
  }

  checkAlerts(
    sessionId: string,
    utterance: Utterance,
    topics: TopicState[],
    agendaItems: string[],
    isMeetingEnd: boolean,
    engagementOnly = false
  ): TrackedAlert[] {
    const alerts: TrackedAlert[] = [];
    const sessionStates = this.sessions.get(sessionId);
    if (!sessionStates) {
      return alerts;
    }

    const state = sessionStates.get(utterance.speaker.speakerId);
    if (
      state &&
      attributable(utterance.speaker) &&
      state.speaker.type === utterance.speaker.type &&
      state.speaker.userId === utterance.speaker.userId &&
      state.toneHistory.at(-1)?.utteranceId === utterance.utteranceId
    ) {
      this.collectSpeakerAlerts(sessionId, state, alerts, engagementOnly);
    }

    if (!engagementOnly && this.config.clarityFromTopicShift) {
      this.collectClarityAlert(sessionId, topics, utterance, alerts);
    }

    if (isMeetingEnd) {
      this.collectAgendaAlert(sessionId, topics, agendaItems, alerts);
    }

    return alerts;
  }

  private collectSpeakerAlerts(
    sessionId: string,
    state: SpeakerState,
    alerts: TrackedAlert[],
    engagementOnly: boolean
  ): void {
    const toneResult = analyzeToneTrajectory(state, this.config);
    if (!engagementOnly && toneResult.alert) {
      const dedupeKey = `${sessionId}:tone_warning:${state.speakerId}`;
      if (!this.firedAlerts.has(dedupeKey)) {
        alerts.push({ ...toneResult.alert, key: dedupeKey });
        this.firedAlerts.add(dedupeKey);
      }
    }

    const engagementResult = detectDisengagement(state, this.config);
    if (engagementResult.alert) {
      const dedupeKey = `${sessionId}:client_disengagement:${state.speakerId}:${engagementResult.level}`;
      if (!this.firedAlerts.has(dedupeKey)) {
        alerts.push({ ...engagementResult.alert, key: dedupeKey });
        this.firedAlerts.add(dedupeKey);
      }
    }
  }

  restoreAlert(sessionId: string, key: string) {
    if (key.startsWith(`${sessionId}:`)) {
      this.firedAlerts.add(key);
    }
  }

  recordClarity(sessionId: string, topicId: string) {
    this.firedAlerts.add(`${sessionId}:missing_clarity:${topicId}`);
  }

  private collectClarityAlert(
    sessionId: string,
    topics: TopicState[],
    utterance: Utterance,
    alerts: TrackedAlert[]
  ): void {
    // Topics are stored in creation order. A renamed or revisited topic can
    // be anywhere in that list. Track the last known assignment in turn order.
    const current = utterance.topicId;
    if (!(current && topics.some((t) => t.topicId === current))) {
      return;
    }
    const prior = this.lastTopics.get(sessionId);
    this.lastTopics.set(sessionId, current);
    if (!prior || prior === current) {
      return;
    }
    const prevTopic = topics.find((t) => t.topicId === prior);
    if (
      !(
        prevTopic &&
        (prevTopic.completeness.hasActionItems ||
          prevTopic.commitmentsMentioned.length)
      )
    ) {
      return;
    }
    // A saved promise can outlive the summary that described its owner or date.
    const { completeness, commitmentsMentioned: promises } = prevTopic;
    const clarityInput: ClarityCheckInput = {
      prevTopicId: prevTopic.topicId,
      prevTopicCompleteness: {
        ...completeness,
        hasActionItems: completeness.hasActionItems || promises.length > 0,
        hasOwner:
          completeness.hasOwner || promises.some((p) => p.owner?.trim()),
        hasDeadline:
          completeness.hasDeadline || promises.some((p) => p.dueDate?.trim()),
      },
      prevTopicUtteranceCount: prevTopic.utteranceCount,
      currentTopicId: utterance.topicId,
      isTopicShift: true,
    };
    const clarityAlert = checkMissingClarity(clarityInput, this.config);
    if (clarityAlert) {
      const dedupeKey = `${sessionId}:missing_clarity:${prevTopic.topicId}`;
      if (!this.firedAlerts.has(dedupeKey)) {
        alerts.push({ ...clarityAlert, key: dedupeKey });
        this.recordClarity(sessionId, prevTopic.topicId);
      }
    }
  }

  private collectAgendaAlert(
    sessionId: string,
    topics: TopicState[],
    agendaItems: string[],
    alerts: TrackedAlert[]
  ): void {
    if (agendaItems.length === 0) {
      return;
    }

    const discussedLabels = topics.map((t) => t.label);
    const agendaInput: AgendaCheckInput = {
      discussedTopicLabels: discussedLabels,
      agendaItems,
    };
    const agendaAlert = checkUndiscussedAgenda(agendaInput, this.config);
    if (agendaAlert) {
      const dedupeKey = `${sessionId}:undiscussed_agenda:meeting_end`;
      if (!this.firedAlerts.has(dedupeKey)) {
        alerts.push({ ...agendaAlert, key: dedupeKey });
        this.firedAlerts.add(dedupeKey);
      }
    }
  }

  getSpeakerState(
    sessionId: string,
    speakerId: string
  ): SpeakerState | undefined {
    return this.sessions.get(sessionId)?.get(speakerId);
  }

  getAllStates(sessionId: string): SpeakerState[] {
    const sessionStates = this.sessions.get(sessionId);
    if (!sessionStates) {
      return [];
    }
    return [...sessionStates.values()];
  }

  getSummaries(sessionId: string): SpeakerStateSummary[] {
    return this.getAllStates(sessionId).map((state) => ({
      speakerId: state.speakerId,
      name: state.speaker.name,
      type: state.speaker.type,
      toneTrajectory: state.toneTrajectory,
      engagementLevel: state.engagementLevel,
      avgResponseLength: state.avgResponseLength,
      responseFrequency: state.responseFrequency,
      recentTone:
        state.toneHistory.length > 0
          ? (state.toneHistory.at(-1)?.tone ?? "neutral")
          : "neutral",
    }));
  }

  closeSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.lastTopics.delete(sessionId);
    for (const key of this.firedAlerts) {
      if (key === sessionId || key.startsWith(`${sessionId}:`)) {
        this.firedAlerts.delete(key);
      }
    }
  }

  closeAll(): void {
    this.sessions.clear();
    this.lastTopics.clear();
    this.firedAlerts.clear();
  }

  private getOrCreateSession(sessionId: string): Map<string, SpeakerState> {
    let sessionStates = this.sessions.get(sessionId);
    if (!sessionStates) {
      sessionStates = new Map();
      this.sessions.set(sessionId, sessionStates);
    }
    return sessionStates;
  }
}

// Transcript revisions can change a classification or a word count, but do
// not represent another response. Keep the retained window in speech order.
function recordTurn(
  state: SpeakerState,
  turn: Utterance,
  classification: ObservedTone
) {
  const history = state.toneHistory;
  const index = history.findIndex((t) => t.utteranceId === turn.utteranceId);
  const previous = history[index];
  const revision = turn.revision ?? 0;
  if (previous) {
    if (previous.revision >= revision) {
      return false;
    }
    state.totalWords -= previous.wordCount;
    history.splice(index, 1);
  } else {
    if (history.length && turn.timestamp < (history[0]?.timestamp ?? 0)) {
      return false;
    }
    state.utteranceCount++;
  }
  const entry = {
    utteranceId: turn.utteranceId,
    timestamp: turn.timestamp,
    revision,
    wordCount: turn.wordCount,
    tone: classification.tone,
    classified: classification.confidence > 0,
  };
  const position = history.findIndex((t) => t.timestamp > turn.timestamp);
  history.splice(position < 0 ? history.length : position, 0, entry);
  state.totalWords += turn.wordCount;
  state.lastSpoke = history.at(-1)?.timestamp ?? turn.timestamp;
  state.speaker = { ...turn.speaker };
  return true;
}
