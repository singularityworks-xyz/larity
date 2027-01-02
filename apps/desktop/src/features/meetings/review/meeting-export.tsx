import { Menu } from "@base-ui/react/menu";
import {
  conversation,
  type MeetingTranscript,
  timestamp,
} from "@larity/contracts/transcript";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { briefItemText, type briefSections } from "./meeting-brief";

interface MeetingDocument {
  client?: string;
  date?: string;
  duration: number | null;
  sections: ReturnType<typeof briefSections>;
  title: string;
  turns: ReturnType<typeof conversation>["turns"];
}
type TextFormat = "md" | "txt";
type Format = TextFormat | "pdf";
const formatLabel = { md: "Markdown", txt: "Plain text", pdf: "PDF" };
type Kind = "Meeting brief" | "Transcript";
const unsafeName = /[\\/:*?"<>|\p{C}]/gu;
const markdownChars = /[\\*_`[\]<>#~|]/g;
const spaces = /\s+/g;

function meetingMetadata(doc: Omit<MeetingDocument, "turns">) {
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

export function meetingFile(
  doc: MeetingDocument,
  kind: Kind,
  format: TextFormat
) {
  const md = format === "md";
  function text(value: string) {
    const clean = value.trim();
    return md ? clean.replace(markdownChars, "\\$&") : clean;
  }
  const meta = [kind, meetingMetadata(doc)].filter(Boolean).join("  ·  ");
  const title = doc.title.replace(spaces, " ").trim();
  const blocks = [md ? `# ${text(title)}` : title, text(meta)];
  if (kind === "Meeting brief") {
    for (const { heading, items, prose } of doc.sections) {
      blocks.push(md ? `## ${heading}` : heading);
      blocks.push(
        Array.from(new Set(items.map(briefItemText)), (line) =>
          prose ? text(line) : `- ${text(line).split("\n").join("\n  ")}`
        ).join("\n")
      );
    }
  } else {
    appendTurns(doc, blocks, md, text);
  }
  return {
    name: filename(title, kind, format),
    content: `${blocks.join("\n\n")}\n`,
  };
}

function appendTurns(
  doc: MeetingDocument,
  blocks: string[],
  md: boolean,
  text: (value: string) => string
) {
  const timed = doc.turns.some(
    (turn) => turn.timestamp > 0 || turn.duration > 0
  );
  for (const turn of doc.turns) {
    if (!turn.text.trim()) {
      continue;
    }
    if (turn.speaker === "Transcript" && doc.turns.length === 1 && !timed) {
      blocks.push(text(turn.text));
      continue;
    }
    const speaker = text(turn.speaker);
    const label = md ? `**${speaker}**` : speaker;
    const time = timed ? `  ·  ${timestamp(turn.timestamp)}` : "";
    blocks.push(`${label}${time}${md ? "  " : ""}\n${text(turn.text)}`);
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
  const link = document.createElement("a");
  link.download = file.name;
  link.href = URL.createObjectURL(
    new Blob([file.content], {
      type:
        typeof file.content === "string"
          ? "text/plain;charset=utf-8"
          : "application/pdf",
    })
  );
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
  return "Download requested";
}

export function MeetingExport(
  doc: Omit<MeetingDocument, "turns"> & {
    transcriptId?: string;
  }
) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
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
        const { briefPdf } = await import("./brief-pdf");
        const content = await briefPdf(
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
      } else {
        const transcript =
          kind === "Transcript"
            ? await api.get<MeetingTranscript>(
                `/meetings/${doc.transcriptId}/transcript`
              )
            : undefined;
        setMessage(
          await save(
            meetingFile(
              { ...doc, turns: conversation(transcript).turns },
              kind,
              format
            )
          )
        );
      }
    } catch {
      setMessage(
        "Couldn’t save the file. Check access to Downloads and try again."
      );
    } finally {
      setBusy(false);
    }
  }
  const hasTranscript = Boolean(doc.transcriptId);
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
      <span className="review-export-status" role="status">
        {message}
      </span>
    </>
  );
}
