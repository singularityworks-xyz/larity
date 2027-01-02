import { type FormEvent, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Back, Steps, Submit } from "./auth-controls";
import { createOrgOrJoin, validateOrgInput } from "./organization";
import { useAuthSession } from "./use-session";

type Mode = "create" | "join";
interface Props {
  createAccount?: () => Promise<string | undefined>;
  onAccountError?: (message: string) => void;
  onBack?: () => void;
  onComplete: () => void;
}
export function WorkspaceSetup({
  createAccount,
  onComplete,
  onBack,
  onAccountError,
}: Props) {
  const navigate = useNavigate();
  const session = useAuthSession();
  const retry = useLocation().state?.retryMembership;
  const [mode, setMode] = useState<Mode>(retry === "join" ? "join" : "create");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState(
    retry
      ? "Your account is ready. Organization setup failed. Check the details and try again."
      : ""
  );
  const [busy, setBusy] = useState(false);
  const join = mode === "join";
  const submitLabel = join ? "Join organization" : "Create organization";
  function switchMode(value: Mode) {
    setMode(value);
    setError("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) {
      return;
    }
    const reason = validateOrgInput(mode, name, code);
    if (reason) {
      setError(reason);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const token = await createAccount?.().catch((err: unknown) => {
        onAccountError?.(
          err instanceof Error ? err.message : "Could not create account"
        );
        return null;
      });
      if (token === null) {
        return;
      }
      try {
        await createOrgOrJoin(mode, name, code, token);
      } catch (err) {
        // A newly registered account must retry membership only, never signup.
        if (createAccount) {
          await navigate("/onboarding", {
            replace: true,
            state: { retryMembership: mode },
          });
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : "Could not set up your organization"
        );
        return;
      }
      await session.refetch().catch(() => undefined);
      onComplete();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {onBack && <Back disabled={busy} onClick={onBack} />}
      <h2>Your organization</h2>
      {createAccount && <Steps step={2} />}
      <p className="desc">Start a workspace or join your team.</p>
      <div className="tabs">
        <button
          aria-pressed={!join}
          disabled={busy}
          onClick={() => switchMode("create")}
          type="button"
        >
          Create new
        </button>
        <button
          aria-pressed={join}
          disabled={busy}
          onClick={() => switchMode("join")}
          type="button"
        >
          Join with code
        </button>
      </div>
      <form onSubmit={submit}>
        <label className="field">
          {join ? "Invite code" : "Organization name"}
          <input
            disabled={busy}
            key={mode}
            maxLength={join ? 64 : 255}
            onChange={(e) => {
              if (join) {
                setCode(e.target.value.toUpperCase());
              } else {
                setName(e.target.value);
              }
            }}
            placeholder={join ? "Enter invite code" : "Studio North"}
            required
            value={join ? code : name}
          />
        </label>
        <small>
          {join
            ? "Enter the code from your team invitation."
            : "Your team will see this name in Larity."}
        </small>
        {error && <p role="alert">{error}</p>}
        <Submit busy={busy}>{busy ? "Saving…" : submitLabel}</Submit>
      </form>
    </>
  );
}
