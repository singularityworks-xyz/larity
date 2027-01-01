import { type FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { z } from "zod";
import { signUp } from "../../lib/auth-client";
import { storeSessionToken } from "../../lib/session-token";
import { Back, Providers, Steps, Submit } from "./auth-controls";
import { AuthSteps } from "./auth-steps";
import { WorkspaceSetup } from "./workspace-setup";

const accountSchema = z
  .object({
    name: z.string().min(2, "Full name must be at least 2 characters"),
    email: z.string().min(1, "Email is required").email("Enter a valid email"),
    password: z.string().min(8, "Password must be at least 8 characters"),
    confirmPassword: z.string(),
  })
  .refine((value) => value.password === value.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export function RegisterPage({
  onWorkspaceStep,
}: {
  onWorkspaceStep: (visible: boolean) => void;
}) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [next, setNext] = useState(false);
  const [error, setError] = useState("");
  function proceed(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = accountSchema.safeParse({
      name,
      email,
      password,
      confirmPassword,
    });
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? "Check your details");
      return;
    }
    setError("");
    onWorkspaceStep(true);
    setNext(true);
  }
  async function createAccount() {
    const result = await signUp.email({ email, name, password });
    if (result.error) {
      throw new Error(result.error.message ?? "Account creation failed");
    }
    const token = result.data?.token;
    if (token) {
      await storeSessionToken(token);
    }
    return token ?? undefined;
  }
  return (
    <AuthSteps step={next ? 2 : 1}>
      {next ? (
        <WorkspaceSetup
          createAccount={createAccount}
          onAccountError={(message) => {
            setError(message);
            onWorkspaceStep(false);
            setNext(false);
          }}
          onBack={() => {
            onWorkspaceStep(false);
            setNext(false);
          }}
          onComplete={() => navigate("/onboarding", { replace: true })}
        />
      ) : (
        <>
          <Back to="/login" />
          <h2>Create account</h2>
          <Steps step={1} />
          <form onSubmit={proceed}>
            <label className="field">
              Full name
              <input
                autoComplete="name"
                onChange={(e) => setName(e.target.value)}
                required
                value={name}
              />
            </label>
            <label className="field">
              Email
              <input
                autoComplete="email"
                onChange={(e) => setEmail(e.target.value)}
                required
                type="email"
                value={email}
              />
            </label>
            <label className="field">
              Password
              <input
                autoComplete="new-password"
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                required
                type="password"
                value={password}
              />
            </label>
            <label className="field">
              Confirm password
              <input
                autoComplete="new-password"
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                type="password"
                value={confirmPassword}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <Submit busy={false}>Continue</Submit>
          </form>
          <Providers compact disabled={false} />
          <div className="foot">
            Already have an account?{" "}
            <Link className="link" to="/login">
              Sign in
            </Link>
          </div>
        </>
      )}
    </AuthSteps>
  );
}
