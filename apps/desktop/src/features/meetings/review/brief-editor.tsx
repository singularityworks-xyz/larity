import { Menu } from "@base-ui/react/menu";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Pencil, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../../lib/api";
import { type briefSections, MeetingBrief } from "./meeting-brief";

type Sections = ReturnType<typeof briefSections>;
interface Revision {
  createdAt: string;
  sections: Sections;
  version: number;
}

type RevisionEntry = Omit<Revision, "sections">;

interface Draft {
  base: number;
  original: Sections;
  sections: Sections;
}

function cleaned(sections: Sections) {
  return sections
    .map((section) => ({
      ...section,
      items: section.items
        .filter((item) => item.label.trim())
        .map((item) => ({
          ...item,
          label: item.label.trim(),
          detail: item.detail || undefined,
          meta: item.meta || undefined,
        })),
    }))
    .filter((section) => section.items.length);
}

export function useBriefEditor(id: string, generated: Sections) {
  const client = useQueryClient();
  const path = `/meetings/${id}/brief-versions`;
  const queryKey = ["brief-versions", id, "latest"];
  const history = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      api.get<Revision | null>(`${path}?view=latest`, { signal }),
    retry: 1,
  });
  const latest = history.data;
  const [menuOpen, setMenuOpen] = useState(false);
  const [selected, select] = useState<number | null>(null);
  const indexKey = ["brief-versions", id, "index"];
  const index = useQuery({
    queryKey: indexKey,
    queryFn: ({ signal }) =>
      api.get<RevisionEntry[]>(`${path}?view=index`, { signal }),
    enabled: Boolean(latest && menuOpen),
  });
  const selectedVersion = useQuery({
    queryKey: ["brief-versions", id, selected],
    queryFn: ({ signal }) =>
      api.get<Revision | null>(`${path}?version=${selected}`, { signal }),
    enabled: selected !== null,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 60_000,
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const current = selected === null ? latest : selectedVersion.data;
  const sections = draft?.sections ?? current?.sections ?? generated;
  const preview = selected !== null;
  const normalized = useMemo(
    () => draft?.sections && cleaned(draft.sections),
    [draft?.sections]
  );
  const originalText = useMemo(
    () => draft?.original && JSON.stringify(cleaned(draft.original)),
    [draft?.original]
  );
  const changed = useMemo(
    () => Boolean(normalized && JSON.stringify(normalized) !== originalText),
    [normalized, originalText]
  );
  const visible = normalized ?? sections;
  const output = history.isSuccess && (!preview || current) ? visible : [];

  function edit() {
    setDraft({
      base: latest?.version ?? 0,
      original: sections,
      sections: sections.map((s) => ({
        ...s,
        items: s.items.map((item) => ({
          ...item,
          detail: item.detail || undefined,
          meta: item.meta || undefined,
        })),
      })),
    });
    setError("");
  }
  function change(sections: Sections) {
    if (draft) {
      setDraft({ ...draft, sections });
    }
  }
  async function save() {
    if (saving) {
      return;
    }
    setError("");
    setSaving(true);
    try {
      const base = draft?.base ?? latest?.version ?? 0;
      const saved = await api.post<Revision>(path, {
        base,
        sections: output,
        original: base === 0 ? draft?.original : undefined,
      });
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, saved);
      client.setQueryData(["brief-versions", id, saved.version], saved);
      client.invalidateQueries({ queryKey: indexKey });
      select(null);
      setDraft(null);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Couldn’t save this brief. Try again."
      );
    } finally {
      setSaving(false);
    }
  }
  return {
    index,
    latest,
    selected,
    selectedVersion,
    setMenuOpen,
    current,
    preview,
    sections,
    output,
    latestSections: history.isSuccess ? (latest?.sections ?? generated) : [],
    edit,
    save,
    saving,
    error,
    change,
    changed,
    draft,
    history,
    choose: (version: number | null) => {
      setError("");
      select(version);
    },
    cancel: () => {
      setDraft(null);
      setError("");
    },
  };
}

function versionName(version: number) {
  return version === 0 ? "Original" : `Version ${version}`;
}

function BriefVersionMenu({
  editor,
  latest,
}: {
  editor: ReturnType<typeof useBriefEditor>;
  latest: Revision;
}) {
  const { index, selected } = editor;
  return (
    <Menu.Root onOpenChange={editor.setMenuOpen}>
      <Menu.Trigger aria-label="Brief versions">
        {versionName(selected ?? latest.version)} <ChevronDown size={14} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={6} style={{ zIndex: 100 }}>
          <Menu.Popup className="meeting-export-menu">
            {index.isPending && (
              <Menu.Item disabled>Loading versions…</Menu.Item>
            )}
            {index.isError && (
              <Menu.Item closeOnClick={false} onClick={() => index.refetch()}>
                Retry loading versions
              </Menu.Item>
            )}
            {index.data?.map((row) => (
              <Menu.Item
                key={row.version}
                onClick={() =>
                  editor.choose(
                    row.version === latest.version ? null : row.version
                  )
                }
              >
                {versionName(row.version)}{" "}
                {row.version === latest.version ? " · Latest" : ""}
                <span>
                  {row.version
                    ? new Date(row.createdAt).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })
                    : "Generated"}
                </span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function VersionStatus({
  version,
}: {
  version: ReturnType<typeof useBriefEditor>["selectedVersion"];
}) {
  if (version.isPending) {
    return <p role="status">Loading version…</p>;
  }
  return (
    <p role="status">
      This version is unavailable.{" "}
      {version.isError && (
        <button onClick={() => version.refetch()} type="button">
          Retry
        </button>
      )}
    </p>
  );
}

export function BriefEditor({
  editor,
}: {
  editor: ReturnType<typeof useBriefEditor>;
}) {
  const {
    current,
    latest,
    selectedVersion,
    sections,
    preview,
    draft,
    history,
    saving,
  } = editor;
  const saveLabel = preview ? "Restore" : "Save";
  if (history.isPending) {
    return <p role="status">Loading brief…</p>;
  }
  if (history.isError && !history.data) {
    return (
      <p role="alert">
        Couldn’t load saved versions.{" "}
        <button onClick={() => history.refetch()} type="button">
          Retry
        </button>
      </p>
    );
  }
  return (
    <>
      <div className="brief-tools">
        <h2>Meeting brief</h2>
        {latest && !draft && (
          <BriefVersionMenu editor={editor} latest={latest} />
        )}
        {draft && (
          <button disabled={saving} onClick={editor.cancel} type="button">
            Cancel
          </button>
        )}
        {draft || preview ? (
          <button
            className="brief-save"
            disabled={
              saving ||
              !editor.output.length ||
              Boolean(draft && !editor.changed)
            }
            onClick={editor.save}
            type="button"
          >
            {saving ? "Saving…" : saveLabel}
          </button>
        ) : (
          sections.length > 0 && (
            <button onClick={editor.edit} type="button">
              <Pencil size={13} /> Edit brief
            </button>
          )
        )}
      </div>
      {editor.error && <p role="alert">{editor.error}</p>}
      {preview && !current && <VersionStatus version={selectedVersion} />}
      {draft ? (
        <fieldset className="review-document" disabled={saving}>
          {sections.map((section) => {
            function update(items: Sections[number]["items"]) {
              editor.change(
                sections.map((s) => (s === section ? { ...s, items } : s))
              );
            }
            return (
              <div id={`brief-${section.heading}`} key={section.heading}>
                <h3>{section.heading}</h3>
                {section.items.map((item, j) => {
                  const name = section.prose
                    ? section.heading
                    : `${section.heading} ${j + 1}`;
                  return (
                    <div className="brief-input" key={name}>
                      {(["label", "detail", "meta"] as const).map((field) =>
                        field === "label" || item[field] !== undefined ? (
                          <textarea
                            aria-label={
                              field === "label" ? name : `${name} ${field}`
                            }
                            key={field}
                            onChange={(event) =>
                              update(
                                section.items.map((entry) =>
                                  entry === item
                                    ? { ...entry, [field]: event.target.value }
                                    : entry
                                )
                              )
                            }
                            placeholder="Leave blank to remove"
                            rows={1}
                            value={item[field]}
                          />
                        ) : null
                      )}
                    </div>
                  );
                })}
                {!section.prose && (
                  <button
                    onClick={() => update([...section.items, { label: "" }])}
                    type="button"
                  >
                    <Plus size={13} /> Add item
                  </button>
                )}
              </div>
            );
          })}
        </fieldset>
      ) : (
        (!preview || current) && <MeetingBrief sections={sections} />
      )}
    </>
  );
}
