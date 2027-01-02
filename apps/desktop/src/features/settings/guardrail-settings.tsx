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

function getSeverityLineClass(severity: GuardrailSeverity): string {
  if (severity === "BLOCK") {
    return "bg-danger-fg";
  }
  if (severity === "WARNING") {
    return "bg-warning-fg";
  }
  return "bg-info-fg";
}

function getSeverityBadgeClass(severity: GuardrailSeverity): string {
  if (severity === "BLOCK") {
    return "border-danger-fg/30 bg-danger-bg/50 text-danger-fg";
  }
  if (severity === "WARNING") {
    return "border-warning-fg/30 bg-warning-bg/50 text-warning-fg";
  }
  return "border-info-fg/30 bg-info-bg/50 text-info-fg";
}

function getGuardrailWrapperClass(isActive: boolean): string {
  return `group relative flex flex-col justify-between overflow-hidden rounded-xl border border-border bg-bg-subtle transition-all duration-300 hover:border-border-strong hover:bg-bg-elevated hover:shadow-sm ${
    isActive ? "" : "opacity-60 grayscale-[0.6]"
  }`;
}

const GuardrailCard = memo(function GuardrailCard({
  g,
  toggleGuardrail,
  canManage,
}: {
  g: PolicyGuardrail;
  canManage: boolean;
  toggleGuardrail: (id: string) => void;
}) {
  const wrapperClass = getGuardrailWrapperClass(g.isActive);

  return (
    <div className={wrapperClass}>
      <div
        className={`absolute top-0 left-0 h-full w-1 ${getSeverityLineClass(
          g.severity
        )}`}
      />
      <div className="p-5 pl-6">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <h3 className="font-semibold text-fg text-sm tracking-tight">
              {g.name}
            </h3>
            <div className="flex items-center gap-1.5">
              <span className="rounded-[4px] border border-border-subtle bg-bg px-2 py-0.5 font-bold text-[9px] text-fg-subtle uppercase tracking-widest">
                {g.ruleType}
              </span>
              <span
                className={`rounded-[4px] border px-2 py-0.5 font-bold text-[9px] uppercase tracking-widest ${getSeverityBadgeClass(
                  g.severity
                )}`}
              >
                {g.severity}
              </span>
            </div>
          </div>

          <button
            aria-checked={g.isActive}
            aria-label={g.name}
            className={`relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors duration-300 ease-in-out ${
              g.isActive ? "bg-success-fg" : "bg-border-strong"
            }`}
            disabled={!canManage}
            onClick={() => toggleGuardrail(g.id)}
            role="switch"
            type="button"
          >
            <span
              className={`pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow ring-0 transition duration-300 ease-in-out ${
                g.isActive ? "translate-x-[14px]" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        <p className="mt-3 max-w-[90%] text-[13px] text-fg-muted leading-relaxed">
          {g.description}
        </p>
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
      {canManage && (
        <div className="mb-4 flex justify-end">
          <button
            aria-expanded={isAdding}
            className={settingsPrimary}
            disabled={pending}
            onClick={() => setIsAdding(!isAdding)}
            type="button"
          >
            {isAdding ? "Cancel" : "Add rule"}
          </button>
        </div>
      )}
      {canManage && isAdding && (
        <form
          className="slide-in-from-top-4 mb-8 animate-in overflow-hidden rounded-xl border border-border bg-bg-elevated duration-300"
          onSubmit={handleAddGuardrail}
        >
          <div className="border-border border-b bg-bg-subtle px-5 py-4">
            <h3 className="font-semibold text-fg text-sm">
              Create New Guardrail
            </h3>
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

      <div className="grid grid-cols-1 gap-4">
        {isLoadingGuardrails ? (
          <div className="flex justify-center py-12">
            <span className="animate-pulse font-medium text-fg-muted text-xs">
              Loading guardrails...
            </span>
          </div>
        ) : (
          guardrails.map((g) => (
            <GuardrailCard
              canManage={canManage && !pending}
              g={g}
              key={g.id}
              toggleGuardrail={toggleGuardrail}
            />
          ))
        )}

        {guardrails.length === 0 && !isAdding && !isLoadingGuardrails && (
          <div className="fade-in flex animate-in flex-col items-center justify-center rounded-xl border border-border border-dashed bg-bg-subtle py-16 text-center duration-500">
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
