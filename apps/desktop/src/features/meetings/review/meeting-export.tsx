import { Menu } from "@base-ui/react/menu";
import {
  type ReviewTurn,
  type TranscriptReviewPage,
  timestamp,
  transcriptPageLimit,
} from "@larity/contracts/transcript";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { briefItemText, type briefSections } from "./meeting-brief";
import { transcriptPage } from "./use-meeting-transcript";

interface MeetingDocument {
  client?: string;
  date?: string;
  duration: number | null;
  sections: ReturnType<typeof briefSections>;
  title: string;
}
type TextFormat = "md" | "txt";
type Format = TextFormat | "pdf";
const formatLabel = { md: "Markdown", txt: "Plain text", pdf: "PDF" };
type Kind = "Meeting brief" | "Transcript";
const unsafeName = /[\\/:*?"<>|\p{C}]/gu;
const markdownChars = /[\\*_`[\]<>#~|]/g;
const spaces = /\s+/g;

function meetingMetadata(doc: MeetingDocument) {
  const date =
    doc.date &&
    new Date(doc.date).toLocaleString(undefined, {
      dateStyle: "long",
      timeStyle: "short",
    });
  return [doc.client, date, doc.duration && timestamp(doc.duration)]
    .filter(Boolean)
    .join("  ·  ");
}

function filename(title: string, kind: Kind, format: Format) {
  const stem = Array.from(
    title.replace(spaces, " ").trim().replace(unsafeName, "-")
  )
    .slice(0, 45)
    .join("");
  return `Larity - ${stem} - ${kind}.${format}`;
}

function formatText(value: string, md: boolean) {
  return md ? value.trim().replace(markdownChars, "\\$&") : value.trim();
}

function documentHeader(doc: MeetingDocument, kind: Kind, md: boolean) {
  const meta = [kind, meetingMetadata(doc)].filter(Boolean).join("  ·  ");
  const title = formatText(doc.title.replace(spaces, " "), md);
  return [md ? `# ${title}` : title, formatText(meta, md)].join("\n\n");
}

function briefFile(doc: MeetingDocument, format: TextFormat) {
  const md = format === "md";
  const blocks = [documentHeader(doc, "Meeting brief", md)];
  for (const { heading, items, prose } of doc.sections) {
    blocks.push(md ? `## ${heading}` : heading);
    blocks.push(
      Array.from(new Set(items.map(briefItemText)), (line) =>
        prose
          ? formatText(line, md)
          : `- ${formatText(line, md).split("\n").join("\n  ")}`
      ).join("\n")
    );
  }
  return {
    name: filename(doc.title, "Meeting brief", format),
    content: `${blocks.join("\n\n")}\n`,
  };
}

function formatTurn(
  turn: ReviewTurn,
  md: boolean,
  timed: boolean,
  total: number
) {
  const text = formatText(turn.text, md);
  if (!text || (turn.speaker === "Transcript" && total === 1 && !timed)) {
    return text;
  }
  const speaker = formatText(turn.speaker, md);
  const label = md ? `**${speaker}**` : speaker;
  const time = timed ? `  ·  ${timestamp(turn.timestamp)}` : "";
  return `${label}${time}${md ? "  " : ""}\n${text}`;
}

interface TranscriptExport {
  doc: MeetingDocument;
  first: TranscriptReviewPage;
  format: TextFormat;
  meetingId: string;
  progress: (percent: number) => void;
  signal: AbortSignal;
}

function transcriptHasTiming(first: TranscriptReviewPage) {
  return (
    first.overview?.hasTiming ??
    (Boolean(first.overview?.timed) ||
      Boolean(
        first.overview?.previews.some((turn) => turn && turn.timestamp > 0)
      ))
  );
}

async function* transcriptChunks({
  doc,
  first,
  format,
  meetingId,
  signal,
  progress,
}: TranscriptExport) {
  const md = format === "md";
  const timed = transcriptHasTiming(first);
  yield documentHeader(doc, "Transcript", md);
  let page = first;
  let position = 0;
  for (;;) {
    if (signal.aborted) {
      throw new Error("Export canceled");
    }
    const blocks: string[] = [];
    for (const turn of page.turns) {
      if (turn.index !== position) {
        throw new Error("Transcript pages are out of order");
      }
      position += 1;
      const block = formatTurn(turn, md, timed, first.total);
      if (block) {
        blocks.push(block);
      }
    }
    if (blocks.length) {
      yield `\n\n${blocks.join("\n\n")}`;
    }
    progress(Math.round((position / first.total) * 100));
    if (page.next === null) {
      break;
    }
    if (page.next !== position - 1 || !page.turns.length) {
      throw new Error("Transcript export did not advance");
    }
    page = await transcriptPage(
      meetingId,
      {
        revision: first.revision,
        after: page.next,
        limit: transcriptPageLimit,
      },
      signal
    );
  }
  if (position !== first.total) {
    throw new Error("Transcript export ended early");
  }
  yield "\n";
}

async function saveTranscript(input: TranscriptExport) {
  const name = filename(input.doc.title, "Transcript", input.format);
  const chunks = transcriptChunks(input);
  if (!isTauri()) {
    const parts: string[] = [];
    for await (const chunk of chunks) {
      parts.push(chunk);
    }
    if (input.signal.aborted) {
      throw new Error("Export canceled");
    }
    return downloadBlob(
      name,
      new Blob(parts, { type: "text/plain;charset=utf-8" })
    );
  }
  const id = crypto.randomUUID();
  await invoke("write_transcript_export", {
    id,
    action: { kind: "begin", name },
  });
  try {
    for await (const text of chunks) {
      if (input.signal.aborted) {
        throw new Error("Export canceled");
      }
      await invoke("write_transcript_export", {
        id,
        action: { kind: "append", text },
      });
    }
    if (input.signal.aborted) {
      throw new Error("Export canceled");
    }
    const completed = await invoke<string>("write_transcript_export", {
      id,
      action: { kind: "finish" },
    });
    return `Saved to Downloads · ${completed}`;
  } finally {
    await invoke("write_transcript_export", { id, action: { kind: "cancel" } });
  }
}

async function save(file: {
  name: string;
  content: string | Uint8Array<ArrayBuffer>;
}) {
  if (isTauri()) {
    const name = await invoke<string>("export_meeting", {
      name: file.name,
      content:
        typeof file.content === "string"
          ? file.content
          : Array.from(file.content),
    });
    return `Saved to Downloads · ${name}`;
  }
  return downloadBlob(
    file.name,
    new Blob([file.content], {
      type:
        typeof file.content === "string"
          ? "text/plain;charset=utf-8"
          : "application/pdf",
    })
  );
}

function downloadBlob(name: string, blob: Blob) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
  return "Download requested";
}

function renderBriefPdf(
  title: string,
  metadata: string,
  sections: MeetingDocument["sections"]
) {
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    const worker = new Worker(
      new URL("./brief-pdf.worker.ts", import.meta.url),
      { type: "module" }
    );
    worker.onmessage = ({
      data,
    }: {
      data: { pdf?: Uint8Array<ArrayBuffer>; error?: string };
    }) => {
      worker.terminate();
      if (data.pdf) {
        resolve(data.pdf);
      } else {
        reject(new Error(data.error ?? "PDF generation failed"));
      }
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message));
    };
    worker.postMessage({ title, metadata, sections });
  });
}

export function MeetingExport(
  doc: MeetingDocument & {
    meetingId: string;
    transcript?: TranscriptReviewPage;
  }
) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!message) {
      return;
    }
    const timer = window.setTimeout(() => setMessage(""), 4000);
    return () => window.clearTimeout(timer);
  }, [message]);
  async function download(kind: Kind, format: Format) {
    setBusy(true);
    setMessage("");
    try {
      if (format === "pdf") {
        const content = await renderBriefPdf(
          doc.title,
          meetingMetadata(doc),
          doc.sections
        );
        setMessage(
          await save({
            name: filename(doc.title, kind, format),
            content: Uint8Array.from(content),
          })
        );
      } else if (kind === "Transcript" && doc.transcript) {
        const controller = new AbortController();
        active.current = controller;
        setProgress(0);
        setMessage(
          await saveTranscript({
            doc,
            format,
            first: doc.transcript,
            meetingId: doc.meetingId,
            signal: controller.signal,
            progress: setProgress,
          })
        );
      } else {
        setMessage(await save(briefFile(doc, format)));
      }
    } catch {
      setMessage(
        active.current?.signal.aborted
          ? "Export canceled"
          : "Couldn’t finish exporting. Try again."
      );
    } finally {
      active.current = null;
      setProgress(null);
      setBusy(false);
    }
  }
  const hasTranscript = Boolean(doc.transcript?.total);
  return (
    <>
      <Menu.Root>
        <Menu.Trigger
          aria-label="Export"
          className="review-export"
          disabled={busy || !(doc.sections.length || hasTranscript)}
        >
          <Download size={15} />
          <span>Export</span>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="end" sideOffset={6} style={{ zIndex: 100 }}>
            <Menu.Popup className="meeting-export-menu">
              {(["Meeting brief", "Transcript"] as const).map((kind) => (
                <Menu.Group key={kind}>
                  <Menu.GroupLabel>{kind}</Menu.GroupLabel>
                  {(kind === "Meeting brief"
                    ? (["pdf", "md", "txt"] as const)
                    : (["md", "txt"] as const)
                  ).map((format) => (
                    <Menu.Item
                      aria-label={`${kind} as ${formatLabel[format]}`}
                      disabled={
                        kind === "Transcript"
                          ? !hasTranscript
                          : !doc.sections.length
                      }
                      key={format}
                      onClick={() => download(kind, format)}
                    >
                      {formatLabel[format]} <span>.{format}</span>
                    </Menu.Item>
                  ))}
                </Menu.Group>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {(message || progress !== null) && (
        <div className="review-export-status">
          <span role="status">
            {progress === null
              ? message
              : `Exporting transcript · ${progress}%`}
          </span>
          {progress !== null && (
            <button onClick={() => active.current?.abort()} type="button">
              Cancel
            </button>
          )}
        </div>
      )}
    </>
  );
}
