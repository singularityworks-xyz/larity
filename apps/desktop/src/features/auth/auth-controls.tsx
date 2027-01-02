import { ArrowLeft, ArrowRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { GitHubIcon, GoogleIcon } from "../../components/icons";
import { startOAuth } from "../../lib/auth-deeplink";

export function Back({
  to,
  onClick,
  disabled,
}: {
  to?: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  const icon = <ArrowLeft size={18} />;
  return to && !disabled ? (
    <Link aria-label="Go back" className="back" to={to}>
      {icon}
    </Link>
  ) : (
    <button
      aria-label="Go back"
      className="back"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {icon}
    </button>
  );
}

export function Submit({
  busy,
  children,
}: {
  busy: boolean;
  children: ReactNode;
}) {
  return (
    <button className="submit" disabled={busy} type="submit">
      {children}
      <ArrowRight size={16} />
    </button>
  );
}

export function Providers({
  compact = false,
  disabled,
}: {
  compact?: boolean;
  disabled: boolean;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState(false);
  async function open(provider: "google" | "github") {
    setOpening(true);
    setError(false);
    try {
      await startOAuth(provider);
    } catch {
      setError(true);
    } finally {
      setOpening(false);
    }
  }
  return (
    <>
      <div className={compact ? "provider-row" : "social"}>
        <button
          disabled={opening || disabled}
          onClick={() => open("google")}
          type="button"
        >
          <GoogleIcon />
          {compact ? "Google" : "Continue with Google"}
        </button>
        <button
          disabled={opening || disabled}
          onClick={() => open("github")}
          type="button"
        >
          <GitHubIcon />
          {compact ? "GitHub" : "Continue with GitHub"}
        </button>
      </div>
      {error && (
        <p role="alert">Could not open browser sign-in. Please try again.</p>
      )}
    </>
  );
}

export function Steps({ step }: { step: 1 | 2 }) {
  return (
    <div className="step">
      <span className="sr-only">Step {step} of 2</span>
      <i className="active" />
      <i className={step === 2 ? "active" : ""} />
    </div>
  );
}
