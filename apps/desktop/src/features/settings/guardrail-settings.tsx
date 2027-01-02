import { memo, useCallback, useEffect, useState } from "react";
import { Dropdown } from "../../components/dropdown";
import { api } from "../../lib/api";
import { settingsPrimary } from "./settings-styles";

export type GuardrailRuleType =
  | "NDA"
  | "LEGAL"
  | "TERMINOLOGY"
  | "INTERNAL"
  | "CUSTOM";
export type GuardrailSeverity = "INFO" | "WARNING" | "BLOCK";

export interface PolicyGuardrail {
  clientId?: string;
  description: string;
  id: string;
  isActive: boolean;
  name: string;
  ruleType: GuardrailRuleType;
  severity: GuardrailSeverity;
}

const severityLabels = { BLOCK: "Block", WARNING: "Warn", INFO: "Inform" };

const GuardrailRow = memo(function GuardrailRow({
  g,
  toggleGuardrail,
  canManage,
}: {
  g: PolicyGuardrail;
  canManage: boolean;
  toggleGuardrail: (id: string) => void;
}) {
  return (
    <div className="settings-rule">
      <div className="min-w-0">
        <h3 className="break-words font-semibold text-sm">{g.name}</h3>
        <p className="settings-muted mt-1 break-words text-[13px] leading-relaxed">
          {g.description}
        </p>
        <p className="settings-muted mt-1 text-xs">{g.ruleType}</p>
      </div>
      <div className="flex items-center gap-3">
        <span className="settings-muted text-xs">
          {severityLabels[g.severity]}
        </span>
        <button
          aria-checked={g.isActive}
          aria-label={g.name}
          className="settings-switch"
          disabled={!canManage}
          onClick={() => toggleGuardrail(g.id)}
          role="switch"
          type="button"
        >
          <span />
        </button>
      </div>
    </div>
  );
});

export function GuardrailSettings({
  canManage,
  orgId,
}: {
  canManage: boolean;
  orgId?: string | null;
}) {
  const [pending, setPending] = useState(false);
  const [warning, setWarning] = useState("");
  const [guardrails, setGuardrails] = useState<PolicyGuardrail[]>([]);
  const [isLoadingGuardrails, setIsLoadingGuardrails] = useState(true);
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newType, setNewType] = useState<GuardrailRuleType>("CUSTOM");
  const [newSeverity, setNewSeverity] = useState<GuardrailSeverity>("WARNING");

  const fetchGuardrails = useCallback(async () => {
    if (!orgId) {
      setIsLoadingGuardrails(false);
      return;
    }
    try {
      const data = await api.get<PolicyGuardrail[]>(
        `/policy-guardrails/?orgId=${orgId}`
      );
      const orgGuardrails = data.filter((g: PolicyGuardrail) => !g.clientId);
      setGuardrails(orgGuardrails);
    } catch (e) {
      setWarning(`Could not load workspace rules: ${String(e)}`);
    } finally {
      setIsLoadingGuardrails(false);
    }
  }, [orgId]);

  useEffect(() => {
    fetchGuardrails();
  }, [fetchGuardrails]);

  async function handleAddGuardrail(e: React.FormEvent) {
    e.preventDefault();
    if (!(newName.trim() && newDesc.trim() && orgId && canManage && !pending)) {
      return;
    }
    setPending(true);
    setWarning("");
    try {
      const newGuardrail = await api.post<PolicyGuardrail>(
        "/policy-guardrails/",
        {
          orgId,
          name: newName.trim(),
          description: newDesc.trim(),
          ruleType: newType,
          severity: newSeverity,
        }
      );
      setGuardrails((previous) => [newGuardrail, ...previous]);
      setIsAdding(false);
      setNewName("");
      setNewDesc("");
      setNewType("CUSTOM");
      setNewSeverity("WARNING");
    } catch (e) {
      setWarning(`Failed to add guardrail: ${String(e)}`);
    } finally {
      setPending(false);
    }
  }

  const toggleGuardrail = useCallback(
    async (id: string) => {
      if (!canManage || pending) {
        return;
      }
      const target = guardrails.find((g) => g.id === id);
      if (!target) {
        return;
      }

      setPending(true);
      setWarning("");
      setGuardrails((prev) =>
        prev.map((g) => (g.id === id ? { ...g, isActive: !g.isActive } : g))
      );

      try {
        if (target.isActive) {
          await api.post(`/policy-guardrails/${id}/deactivate`);
        } else {
          await api.post(`/policy-guardrails/${id}/activate`);
        }
      } catch (e) {
        setGuardrails((prev) =>
          prev.map((g) =>
            g.id === id ? { ...g, isActive: target.isActive } : g
          )
        );
        setWarning(`Failed to toggle guardrail: ${String(e)}`);
      } finally {
        setPending(false);
      }
    },
    [canManage, guardrails, pending]
  );

  async function seedDefaultGuardrails() {
    if (!(orgId && canManage)) {
      return;
    }
    setIsLoadingGuardrails(true);
    try {
      await api.post("/policy-guardrails/seed", { orgId });
      await fetchGuardrails();
    } catch (e) {
      setWarning(`Failed to load defaults: ${String(e)}`);
      setIsLoadingGuardrails(false);
    }
  }

  return (
    <div className="min-w-0">
      {warning && (
        <p
          className="mb-3 rounded-lg bg-warning-bg p-3 text-warning-fg text-xs"
          role="alert"
        >
          {warning}
        </p>
      )}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="settings-muted max-w-[42ch] text-[13px]">
          These rules apply to every client in your workspace.
        </p>
        {canManage && (
          <button
            aria-expanded={isAdding}
            className={settingsPrimary}
            disabled={pending}
            onClick={() => setIsAdding(!isAdding)}
            type="button"
          >
            {isAdding ? "Cancel" : "Add rule"}
          </button>
        )}
      </div>
      {canManage && isAdding && (
        <form
          className="mb-5 rounded-lg border border-(--workspace-line)"
          onSubmit={handleAddGuardrail}
        >
          <div className="px-5 pt-4">
            <h3 className="font-semibold text-fg text-sm">New rule</h3>
          </div>

          <div className="p-5">
            <div className="mb-5 grid grid-cols-1 gap-5 md:grid-cols-[1fr_200px]">
              <div className="flex flex-col gap-2">
                <label
                  className="font-semibold text-[11px] text-fg-muted uppercase tracking-wider"
                  htmlFor="policy-name"
                >
                  Policy Name
                </label>
                <input
                  className="rounded-md border border-border bg-bg px-3 py-2 text-fg text-sm outline-none transition-colors placeholder:text-fg-subtle focus:border-ring"
                  id="policy-name"
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. strict internal NDA"
                  required
                  value={newName}
                />
              </div>

              <div className="grid grid-cols-2 gap-4 md:grid-cols-1">
                <div className="flex flex-col gap-2">
                  <label
                    className="font-semibold text-[11px] text-fg-muted uppercase tracking-wider"
                    htmlFor="rule-type"
                  >
                    Rule Type
                  </label>
                  <Dropdown
                    className="rounded-md border border-border bg-bg px-3 py-2 text-fg text-sm outline-none transition-colors focus:border-ring"
                    id="rule-type"
                    onValueChange={(selected) => setNewType(selected)}
                    options={[
                      { value: "NDA", label: "NDA" },
                      { value: "LEGAL", label: "Legal" },
                      { value: "TERMINOLOGY", label: "Terminology" },
                      { value: "INTERNAL", label: "Internal" },
                      { value: "CUSTOM", label: "Custom" },
                    ]}
                    value={newType}
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <label
                    className="font-semibold text-[11px] text-fg-muted uppercase tracking-wider"
                    htmlFor="severity"
                  >
                    Severity
                  </label>
                  <Dropdown
                    className="rounded-md border border-border bg-bg px-3 py-2 text-fg text-sm outline-none transition-colors focus:border-ring"
                    id="severity"
                    onValueChange={(selected) => setNewSeverity(selected)}
                    options={[
                      { value: "INFO", label: "Info" },
                      { value: "WARNING", label: "Warning" },
                      { value: "BLOCK", label: "Block" },
                    ]}
                    value={newSeverity}
                  />
                </div>
              </div>
            </div>

            <div className="mb-6 flex flex-col gap-2">
              <label
                className="font-semibold text-[11px] text-fg-muted uppercase tracking-wider"
                htmlFor="enforcement-criteria"
              >
                Enforcement Criteria
              </label>
              <textarea
                className="resize-none rounded-md border border-border bg-bg px-3 py-2 text-fg text-sm outline-none transition-colors placeholder:text-fg-subtle focus:border-ring"
                id="enforcement-criteria"
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Describe the exact criteria for this rule. The LLM will use this to evaluate live speech and generate compliance alerts."
                required
                rows={3}
                value={newDesc}
              />
            </div>

            <div className="flex justify-end border-border-subtle border-t pt-4">
              <button
                className="inline-flex h-8 items-center justify-center rounded-md bg-accent px-5 font-semibold text-fg-on-accent text-xs transition-transform hover:scale-[1.02] active:scale-95"
                disabled={pending}
                type="submit"
              >
                Save Guardrail
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="settings-dashed-list">
        {isLoadingGuardrails ? (
          <div className="flex justify-center py-12">
            <span className="animate-pulse font-medium text-fg-muted text-xs">
              Loading guardrails...
            </span>
          </div>
        ) : (
          guardrails.map((g) => (
            <GuardrailRow
              canManage={canManage && !pending}
              g={g}
              key={g.id}
              toggleGuardrail={toggleGuardrail}
            />
          ))
        )}

        {guardrails.length === 0 && !isAdding && !isLoadingGuardrails && (
          <div className="flex flex-col items-start py-6">
            <p className="font-medium text-fg text-sm">
              No workspace guardrails
            </p>
            <p className="mt-1.5 mb-5 text-fg-muted text-xs">
              Workspace rules appear here once they are added.
            </p>
            {canManage && (
              <button
                className="inline-flex h-8 items-center justify-center rounded-md border border-border bg-bg px-5 font-semibold text-[11px] text-fg uppercase tracking-wide transition-all hover:scale-[1.02] hover:bg-bg-elevated active:scale-95"
                disabled={pending}
                onClick={seedDefaultGuardrails}
                type="button"
              >
                Load default rules
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
