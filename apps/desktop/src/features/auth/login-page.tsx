import { type FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { z } from "zod";
import { signIn } from "../../lib/auth-client";
import { CONTROL_URL } from "../../lib/env";
import { storeSessionToken } from "../../lib/session-token";
import { Back, Providers, Submit } from "./auth-controls";

const loginSchema = z.object({
  email: z.string().min(1, "Email is required").email("Enter a valid email"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

export function LoginPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const callbackError =
    params.get("error") === "oauth_verification_failed"
      ? "Browser sign-in could not be verified. Please try again."
      : null;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Invalid input");
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const result = await signIn.email({
        email: parsed.data.email,
        password: parsed.data.password,
      });

      if (result.error) {
        setError(result.error.message ?? "Sign in failed");
        return;
      }

      const token = result.data?.token;
      if (token) {
        await storeSessionToken(token);
      }
      navigate("/");
    } catch {
      setError(
        "Could not reach the sign-in service. Check your connection and try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function enterPreview() {
    setIsSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`${CONTROL_URL}/auth/preview-session`, {
        method: "POST",
      });
      if (!response.ok) {
        throw new Error("Unable to start preview session");
      }
      await navigate("/home", { replace: true });
    } catch {
      setError("Could not start the demo session. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <>
      <Back disabled={isSubmitting} to="/welcome" />
      <h2>Welcome back</h2>
      {import.meta.env.VITE_UI_PREVIEW && (
        <button
          className="submit"
          disabled={isSubmitting}
          onClick={enterPreview}
          type="button"
        >
          Continue as demo user
        </button>
      )}
      <Providers disabled={isSubmitting} />
      <div className="line">or sign in with email</div>
      <form onSubmit={onSubmit}>
        <label className="field">
          Email
          <input
            autoComplete="email"
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            required
            type="email"
            value={email}
          />
        </label>
        <label className="field">
          Password
          <input
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
            required
            type="password"
            value={password}
          />
        </label>
        {(error || callbackError) && (
          <p role="alert">{error ?? callbackError}</p>
        )}
        <Submit busy={isSubmitting}>
          {isSubmitting ? "Signing in…" : "Sign in"}
        </Submit>
      </form>
      <div className="foot">
        New to Larity?{" "}
        <Link className="link" to="/register">
          Create account
        </Link>
      </div>
    </>
  );
}
