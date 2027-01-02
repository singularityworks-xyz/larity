import type { ReactNode } from "react";
import type { MeetingInsights } from "./types";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="font-bold font-heading text-fg text-lg tracking-tight">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Detail({ children }: { children: ReactNode }) {
  return (
    <div className="mt-1 whitespace-pre-line text-sm text-text-secondary leading-6">
      {children}
    </div>
  );
}

function label(value: string) {
  return value.toLowerCase().replace(/_/g, " ");
}

export function MeetingBrief({ insights }: { insights?: MeetingInsights }) {
  const {
    analysis,
    decisions = [],
    tasks = [],
    openQuestions = [],
    importantPoints = [],
  } = insights ?? {};
  if (
    !(
      analysis ||
      decisions.length ||
      tasks.length ||
      importantPoints.length ||
      openQuestions.length
    )
  ) {
    return (
      <p className="text-sm text-text-secondary">
        No meeting brief is available yet.
      </p>
    );
  }
  const people = new Map<string, string>();
  for (const person of analysis?.speakers ?? []) {
    if (person.participantId) {
      people.set(person.participantId, person.name || person.speakerLabel);
    }
  }
  return (
    <article className="mx-auto max-w-[640px] space-y-8 break-words text-[15px] text-fg leading-7">
      {analysis && (
        <header className="space-y-4">
          {analysis.purpose && (
            <p className="font-heading font-semibold text-xl leading-8 tracking-tight">
              {analysis.purpose}
            </p>
          )}
          <p className="whitespace-pre-line">{analysis.prose}</p>
          {analysis.outcome && analysis.outcome !== analysis.prose && (
            <p className="border-accent border-l-2 pl-4">
              <strong>Outcome</strong> · {analysis.outcome}
            </p>
          )}
        </header>
      )}
      {Boolean(decisions.length) && (
        <Section title="Decisions">
          <ul className="list-disc space-y-3 pl-5 marker:text-text-tertiary">
            {decisions.map((d) => (
              <li key={d.id}>
                <strong>{d.title}</strong>
                {d.status !== "ACTIVE" && <em> · {label(d.status)}</em>}
                {d.content !== d.title && <Detail>{d.content}</Detail>}
                {d.rationale && <Detail>Why · {d.rationale}</Detail>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {Boolean(tasks.length) && (
        <Section title="Next steps">
          <ul className="divide-y divide-border">
            {tasks.map((t) => (
              <li className="py-3 first:pt-0" key={t.id}>
                <div className="font-semibold">{t.title}</div>
                {t.description && t.description !== t.title && (
                  <Detail>{t.description}</Detail>
                )}
                <div className="mt-1 text-text-secondary text-xs">
                  {[
                    t.assigneeId && people.get(t.assigneeId),
                    t.dueAt && `Due ${new Date(t.dueAt).toLocaleDateString()}`,
                    label(t.status),
                    `${label(t.priority)} priority`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {Boolean(openQuestions.length) && (
        <Section title="Questions">
          <ul className="list-disc space-y-3 pl-5 marker:text-text-tertiary">
            {openQuestions.map((q) => (
              <li key={q.id}>
                {q.question}
                {q.status !== "OPEN" && <em> · {label(q.status)}</em>}
                {q.context && <Detail>{q.context}</Detail>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {Boolean(importantPoints.length) && (
        <Section title="Highlights">
          <ul className="space-y-3">
            {importantPoints.map((p) => (
              <li key={p.id}>
                <span className="mr-2 inline-block font-medium text-text-secondary capitalize">
                  {label(p.category)} ·
                </span>
                {p.content}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {analysis && analysis.keyMoments.length > 0 && (
        <Section title="Discussion timeline">
          <ol className="space-y-3">
            {analysis.keyMoments.map((moment) => (
              <li
                className="flex gap-4"
                key={moment.timestamp + moment.description}
              >
                <span className="font-mono text-text-secondary text-xs leading-7">
                  {formatTime(moment.timestamp)}
                </span>
                <span>{moment.description}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}
      {analysis && (
        <footer className="border-border border-t pt-4 text-sm text-text-secondary">
          {analysis.speakers.length > 0 && (
            <p>
              {analysis.speakers
                .map((s) => s.name || s.speakerLabel)
                .join(", ")}
            </p>
          )}
          <p>
            Tone · {label(analysis.tone)} &nbsp; Client sentiment ·{" "}
            {label(analysis.clientSentiment)}
          </p>
        </footer>
      )}
    </article>
  );
}

export function formatTime(seconds: number) {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
