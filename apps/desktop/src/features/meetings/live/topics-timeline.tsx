import type { LiveTopic } from "./types";

interface TopicsTimelineProps {
  activeTopicId: string | null;
  meetingStartedAtMs: number;
  onSelectTopic: (topic: LiveTopic) => void;
  topics: LiveTopic[];
}

export function TopicsTimeline({
  topics,
  meetingStartedAtMs,
  activeTopicId,
  onSelectTopic,
}: TopicsTimelineProps) {
  if (!topics.length) {
    return null;
  }
  return (
    <nav aria-label="Conversation topics" className="live-topics">
      {topics.map((topic) => {
        const seconds = Math.max(
          0,
          Math.floor((topic.startedAt - meetingStartedAtMs) / 1000)
        );
        const offset =
          Math.floor(seconds / 60) +
          ":" +
          String(seconds % 60).padStart(2, "0");
        return (
          <button
            aria-pressed={topic.id === activeTopicId}
            key={topic.id}
            onClick={() => onSelectTopic(topic)}
            title={`${topic.label} · ${offset}`}
            type="button"
          >
            {topic.label}
          </button>
        );
      })}
    </nav>
  );
}
