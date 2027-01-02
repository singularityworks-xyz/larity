import { timestamp } from "./conversation";
import type { MeetingInsights } from "./types";

interface BriefSection {
  heading: string;
  lines: string[];
  prose?: boolean;
}

function sentence(...parts: (string | undefined | null)[]) {
  return [...new Set(parts.filter(Boolean))].join(" — ");
}

export function briefSections(insights?: MeetingInsights): BriefSection[] {
  if (!insights) {
    return [];
  }
  const { analysis, decisions, tasks, importantPoints, openQuestions } =
    insights;
  const sections: BriefSection[] = [];
  function paragraph(heading: string, text?: string) {
    if (text?.trim()) {
      sections.push({ heading, lines: [text.trim()], prose: true });
    }
  }
  paragraph("Overview", analysis?.prose);
  paragraph("Purpose", analysis?.purpose);
  paragraph("Outcome", analysis?.outcome);
  sections.push(
    {
      heading: "Key moments",
      lines: (analysis?.keyMoments ?? []).map(
        (moment) => `${timestamp(moment.timestamp)}   ${moment.description}`
      ),
    },
    {
      heading: "Decisions",
      lines: decisions.map((d) =>
        sentence(
          d.title,
          d.content,
          d.rationale,
          d.status === "ACTIVE" ? null : d.status.toLowerCase()
        )
      ),
    },
    {
      heading: "Next steps",
      lines: tasks.map((task) =>
        sentence(
          task.title,
          task.description,
          task.dueAt
            ? `Due ${new Date(task.dueAt).toLocaleDateString()}`
            : null,
          task.status.toLowerCase().replace("_", " ")
        )
      ),
    },
    {
      heading: "Questions",
      lines: openQuestions.map((q) =>
        sentence(
          q.question,
          q.context,
          q.status === "OPEN" ? null : q.status.toLowerCase()
        )
      ),
    },
    {
      heading: "Highlights",
      lines: importantPoints.map(
        (point) =>
          `${point.category[0]}${point.category.slice(1).toLowerCase()} · ${point.content}`
      ),
    }
  );
  paragraph(
    "Participants",
    analysis?.speakers?.map((s) => s.name || s.speakerLabel).join(", ")
  );
  paragraph(
    "Conversation",
    [
      analysis?.tone && `Tone · ${analysis.tone.toLowerCase()}`,
      analysis?.clientSentiment &&
        `Client sentiment · ${analysis.clientSentiment.toLowerCase()}`,
    ]
      .filter(Boolean)
      .join("     ")
  );
  return sections.filter((section) => section.lines.length);
}

export function briefText(sections: BriefSection[]) {
  return sections
    .map((section) =>
      [
        section.heading,
        ...section.lines.map((line) => (section.prose ? line : `• ${line}`)),
      ].join("\n")
    )
    .join("\n\n");
}

export function MeetingBrief({ sections }: { sections: BriefSection[] }) {
  if (!sections.length) {
    return <p>No brief available yet.</p>;
  }
  return (
    <article className="review-document">
      {sections.map(({ heading, lines, prose }) => (
        <div id={`brief-${heading}`} key={heading}>
          <h3>{heading}</h3>
          {prose ? (
            <p>{lines[0]}</p>
          ) : (
            <ul>
              {Array.from(new Set(lines)).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </article>
  );
}
