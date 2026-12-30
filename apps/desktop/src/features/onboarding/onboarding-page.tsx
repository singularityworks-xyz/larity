import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Check, Mic, MonitorUp, Shield } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useState } from "react";
import { useLoaderData, useLocation, useNavigate } from "react-router-dom";
import { TitleBar } from "../../components/title-bar";
import {
  buttonClass,
  cx,
  formErrorClass,
  inputClass,
  permissionDescriptionClass,
  permissionInfoClass,
  permissionLabelClass,
  permissionStateClass,
  permissionStatusClass,
  statusDotClass,
  wizardBodyClass,
  wizardCardClass,
  wizardFooterClass,
  wizardHeaderClass,
  wizardPageClass,
  wizardStepLabelClass,
  wizardTitleClass,
} from "../../lib/ui";
import { createOrgOrJoin, validateOrgInput } from "../auth/organization";
import { useAuthSession } from "../auth/use-session";

type PermissionKey = "microphone" | "systemAudio" | "notifications";

interface PermissionState {
  detail?: string;
  requested: boolean;
  status: "idle" | "requested" | "granted" | "denied" | "unavailable";
}

type Permissions = Record<PermissionKey, PermissionState>;

function usePermissions() {
  const [permissions, setPermissions] = useState<Permissions>({
    microphone: { status: "idle", requested: false },
    systemAudio: { status: "idle", requested: false },
    notifications: { status: "idle", requested: false },
  });

  const checkAudio = useCallback(async (key: "microphone" | "systemAudio") => {
    setPermissions((prev) => ({
      ...prev,
      [key]: { status: "requested", requested: true },
    }));
    try {
      const signal = await invoke<boolean>("audio_preflight", {
        system: key === "systemAudio",
      });
      setPermissions((prev) => ({
        ...prev,
        [key]: {
          requested: true,
          status: "granted",
          detail: signal ? "Signal detected" : "Connected, currently silent",
        },
      }));
    } catch (error) {
      setPermissions((prev) => ({
        ...prev,
        [key]: {
          status: "unavailable",
          requested: true,
          detail: audioHelp(key, String(error)),
        },
      }));
    }
  }, []);
  const requestMicrophone = () => checkAudio("microphone");
  const requestSystemAudio = () => checkAudio("systemAudio");

  const requestNotifications = useCallback(async () => {
    setPermissions((prev) => ({
      ...prev,
      notifications: { status: "idle", requested: true },
    }));

    if (!("Notification" in window)) {
      setPermissions((prev) => ({
        ...prev,
        notifications: { status: "unavailable", requested: true },
      }));
      return;
    }

    const result = await Notification.requestPermission();
    setPermissions((prev) => ({
      ...prev,
      notifications: {
        status: result === "granted" ? "granted" : "denied",
        requested: true,
      },
    }));
  }, []);

  const canProceed =
    permissions.microphone.status === "granted" &&
    permissions.systemAudio.status !== "requested";

  return {
    permissions,
    requestMicrophone,
    requestSystemAudio,
    requestNotifications,
    canProceed,
  };
}

function permissionStateLabel(state: PermissionState, onRequest: () => void) {
  if (state.status === "granted") {
    return (
      <>
        <Check size={12} />
        <span className="text-success-fg">Granted</span>
      </>
    );
  }

  if (state.status === "requested") {
    return <span role="status">Checking…</span>;
  }

  return (
    <button
      className={buttonClass({ size: "sm", variant: "secondary" })}
      onClick={onRequest}
      type="button"
    >
      {state.requested ? "Retry" : "Request"}
    </button>
  );
}

function permissionStatusDot(state: PermissionState) {
  if (state.status === "granted") {
    return <div className={cx(statusDotClass, "bg-success-fg")} />;
  }
  if (state.status === "denied") {
    return <div className={cx(statusDotClass, "bg-danger-fg")} />;
  }
  return null;
}

function PermissionRow({
  icon,
  label,
  description,
  state,
  onRequest,
}: {
  icon: ReactNode;
  label: string;
  description: string;
  state: PermissionState;
  onRequest: () => void;
}) {
  return (
    <div className={permissionStatusClass}>
      <div className="flex items-center gap-2.5">
        <div className="shrink-0 text-fg-subtle">{icon}</div>
        <div className={permissionInfoClass}>
          <span className={permissionLabelClass}>{label}</span>
          <span className={permissionDescriptionClass}>
            {state.detail ?? description}
          </span>
        </div>
      </div>
      <div className={permissionStateClass}>
        {permissionStateLabel(state, onRequest)}
        {permissionStatusDot(state)}
      </div>
    </div>
  );
}

function StepPermissions({ onComplete }: { onComplete: () => void }) {
  const {
    permissions,
    requestMicrophone,
    requestSystemAudio,
    requestNotifications,
    canProceed,
  } = usePermissions();

  const allRequested =
    permissions.microphone.requested &&
    permissions.systemAudio.requested &&
    permissions.notifications.requested;

  return (
    <>
      <div className={wizardBodyClass}>
        <PermissionRow
          description="Required for voice detection and assistant"
          icon={<Mic size={14} />}
          label="Microphone access"
          onRequest={requestMicrophone}
          state={permissions.microphone}
        />
        <PermissionRow
          description="Play a sound to test. Meeting capture may include other apps. If unavailable, only your mic will be recorded."
          icon={<MonitorUp size={14} />}
          label="System audio loopback"
          onRequest={requestSystemAudio}
          state={permissions.systemAudio}
        />
        <PermissionRow
          description="For meeting alerts and reminders"
          icon={<Shield size={14} />}
          label="Notifications"
          onRequest={requestNotifications}
          state={permissions.notifications}
        />
      </div>

      <div className={wizardFooterClass}>
        <button
          className={buttonClass({ size: "lg" })}
          disabled={!canProceed}
          onClick={onComplete}
          type="button"
        >
          Continue
          <ArrowRight size={14} />
        </button>
      </div>

      {allRequested && !canProceed ? (
        <p className={cx(formErrorClass, "mt-3 text-center")}>
          Check microphone access in system settings, then retry.
        </p>
      ) : null}
    </>
  );
}

function audioHelp(key: "microphone" | "systemAudio", reason: string) {
  const mic = key === "microphone";
  if (navigator.platform.startsWith("Mac")) {
    const category = mic ? "Microphone" : "Screen & System Audio Recording";
    return `${reason} Check Privacy & Security → ${category} for Larity, then reopen the app if prompted.`;
  }
  if (navigator.platform.startsWith("Win")) {
    return mic
      ? "Check microphone access for desktop apps in Windows privacy settings."
      : `${reason} Check the default Windows playback device and play audio before retrying.`;
  }
  return mic
    ? `${reason} Check your input in Sound settings.`
    : `${reason} Check that parec or pw-record is installed and your output is active.`;
}

function WorkspaceSetup({ onComplete }: { onComplete: () => void }) {
  const retry = useLocation().state?.retryMembership;
  const [mode, setMode] = useState<"create" | "join">(
    retry === "join" ? "join" : "create"
  );
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(
    retry
      ? "Your account is ready. Organization setup failed. Check the details and try again."
      : ""
  );
  const session = useAuthSession();
  const creating = mode === "create";
  async function submit() {
    const reason = validateOrgInput(mode, name.trim(), code.trim());
    if (reason) {
      setError(reason);
      return;
    }
    setBusy(true);
    try {
      await createOrgOrJoin(mode, name.trim(), code.trim());
      await session.refetch();
      onComplete();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not set up your organization"
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label>
        Organization
        <select
          className={inputClass}
          disabled={busy}
          onChange={(e) => {
            setMode(e.target.value === "create" ? "create" : "join");
            setError("");
          }}
          value={mode}
        >
          <option value="create">Create an organization</option>
          <option value="join">Join with an invite</option>
        </select>
      </label>
      <label>
        {creating ? "Organization name" : "Invite code"}
        <input
          className={inputClass}
          disabled={busy}
          onChange={(e) => {
            if (creating) {
              setName(e.target.value);
            } else {
              setCode(e.target.value.toUpperCase());
            }
          }}
          required
          value={creating ? name : code}
        />
      </label>
      {error && (
        <p className={formErrorClass} role="alert">
          {error}
        </p>
      )}
      <button
        className={buttonClass({ size: "lg" })}
        disabled={busy}
        type="submit"
      >
        {busy ? "Saving…" : "Continue"}
      </button>
    </form>
  );
}

export function OnboardingPage() {
  const { hasOrg } = useLoaderData<{ hasOrg: boolean }>();
  const [ready, setReady] = useState(hasOrg);
  const navigate = useNavigate();
  return (
    <>
      <TitleBar />
      <div className={cx(wizardPageClass, "pt-9")}>
        <div className={wizardCardClass}>
          <div className={wizardHeaderClass}>
            <h1 className={wizardTitleClass}>Set up Larity</h1>
            <p className={wizardStepLabelClass}>
              {ready
                ? "Check your meeting devices"
                : "Choose your organization"}
            </p>
          </div>
          {ready ? (
            <StepPermissions
              onComplete={() => navigate("/home", { replace: true })}
            />
          ) : (
            <WorkspaceSetup onComplete={() => setReady(true)} />
          )}
        </div>
      </div>
    </>
  );
}
