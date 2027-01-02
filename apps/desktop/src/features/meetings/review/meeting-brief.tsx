import { timestamp } from "@larity/contracts/transcript";
import type { MeetingInsights } from "./types";

interface BriefItem {
  detail?: string;
  label: string;
  meta?: string;
}

interface BriefSection {
  heading: string;
  items: BriefItem[];
  prose?: boolean;
}

function paragraph(heading: string, value?: string): BriefSection {
  const label = value?.trim();
  return { heading, items: label ? [{ label }] : [], prose: true };
}

function detail(label: string, ...values: (string | null | undefined)[]) {
  return [...new Set(values)]
    .filter((value) => value && value !== label)
    .join("\n\n");
}

function status(value: string) {
  return value.toLowerCase().replace(/_/g, " ");
}

export function briefSections(insights?: MeetingInsights): BriefSection[] {
  if (!insights) {
    return [];
  }
  const { analysis, decisions, tasks, importantPoints, openQuestions } =
    insights;
  const sections: BriefSection[] = [
    paragraph("Summary", analysis?.prose),
    paragraph("Purpose", analysis?.purpose),
    paragraph("Outcome", analysis?.outcome),
    {
      heading: "Decisions",
      items: decisions.map((decision) => ({
        label: decision.title,
        detail: detail(decision.title, decision.content, decision.rationale),
        meta:
          decision.status === "ACTIVE" ? undefined : status(decision.status),
      })),
    },
    {
      heading: "Next steps",
      items: tasks.map((task) => ({
        label: task.title,
        detail: detail(task.title, task.description),
        meta: [
          task.dueAt && `Due ${new Date(task.dueAt).toLocaleDateString()}`,
          task.status !== "OPEN" &&
            status(task.status) !== "todo" &&
            status(task.status),
        ]
          .filter(Boolean)
          .join(" · "),
      })),
    },
    {
      heading: "Highlights",
      items: importantPoints.map((point) => ({
        label: point.content,
        meta: status(point.category),
      })),
    },
    {
      heading: "Questions",
      items: openQuestions.map((question) => ({
        label: question.question,
        detail: detail(question.question, question.context),
        meta: question.status === "OPEN" ? undefined : status(question.status),
      })),
    },
    {
      heading: "Key moments",
      items: [...(analysis?.keyMoments ?? [])]
        .sort((a, b) => a.timestamp - b.timestamp)
        .map((moment) => ({
          label: moment.description,
          meta: timestamp(moment.timestamp),
        })),
    },
    paragraph(
      "Participants",
      analysis?.speakers?.map((s) => s.name || s.speakerLabel).join(", ")
    ),
    paragraph(
      "Conversation",
      [
        analysis?.tone && `Tone · ${status(analysis.tone)}`,
        analysis?.clientSentiment &&
          `Client sentiment · ${status(analysis.clientSentiment)}`,
      ]
        .filter(Boolean)
        .join("     ")
    ),
  ];
  return sections.filter(({ items }) => items.length);
}

export function briefItemText({ label, detail: body, meta }: BriefItem) {
  return [meta ? `${label} (${meta})` : label, body]
    .filter(Boolean)
    .join("\n\n");
}

export function briefText(sections: BriefSection[]) {
  return sections
    .map(({ heading, items, prose }) =>
      [
        heading,
        ...items.map((item) =>
          prose ? briefItemText(item) : `• ${briefItemText(item)}`
        ),
      ].join("\n\n")
    )
    .join("\n\n");
}

export function MeetingBrief({ sections }: { sections: BriefSection[] }) {
  if (!sections.length) {
    return <p>No brief available yet.</p>;
  }
  return (
    <article className="review-document">
      {sections.map(({ heading, items, prose }) => (
        <div id={`brief-${heading}`} key={heading}>
          <h3>{heading}</h3>
          {prose ? (
            <p>{items[0]?.label}</p>
          ) : (
            <ul>
              {items.map(({ label, detail: body, meta }) => (
                <li key={`${label}-${meta}-${body}`}>
                  <strong>{label}</strong>
                  {meta && <small>{meta}</small>}
                  {body && <p>{body}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </article>
  );
}
