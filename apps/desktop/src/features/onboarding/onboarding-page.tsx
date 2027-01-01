import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Check, Mic, MonitorUp, Shield } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useState } from "react";
import { useRouteLoaderData } from "react-router-dom";
import {
  buttonClass,
  cx,
  formErrorClass,
  permissionDescriptionClass,
  permissionInfoClass,
  permissionLabelClass,
  permissionStateClass,
  permissionStatusClass,
  statusDotClass,
  wizardBodyClass,
  wizardFooterClass,
} from "../../lib/ui";
import type { Appearance } from "../auth/appearance";
import { AuthSteps } from "../auth/auth-steps";
import { WorkspaceSetup } from "../auth/workspace-setup";
import { AppearanceStep } from "./appearance-step";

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
    <div className={cx(permissionStatusClass, "permission-row")}>
      <div className="flex items-center gap-2.5">
        <div className="shrink-0 text-fg-subtle">{icon}</div>
        <div className={permissionInfoClass}>
          <span className={permissionLabelClass}>{label}</span>
          <small className={permissionDescriptionClass}>
            {state.detail ?? description}
          </small>
        </div>
      </div>
      <div className={permissionStateClass}>
        {permissionStateLabel(state, onRequest)}
        {permissionStatusDot(state)}
      </div>
    </div>
  );
}

function StepPermissions({
  opening,
  onComplete,
}: {
  opening: boolean;
  onComplete: () => void;
}) {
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
          className="submit"
          disabled={opening}
          onClick={onComplete}
          type="button"
        >
          {canProceed ? "Open Larity" : "Skip for now"}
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

export function OnboardingPage({
  appearance,
  onAppearance,
  onComplete,
}: {
  appearance: Appearance;
  onAppearance: (value: Partial<Appearance>, boost?: boolean) => void;
  onComplete: () => void;
}) {
  const data = useRouteLoaderData<{ hasOrg: boolean }>("setup");
  const [ready, setReady] = useState(Boolean(data?.hasOrg));
  const [checkingDevices, setCheckingDevices] = useState(false);
  const [opening, setOpening] = useState(false);
  let step = 1;
  let content = <WorkspaceSetup onComplete={() => setReady(true)} />;
  if (ready) {
    step = 2;
    content = (
      <AppearanceStep
        onChange={onAppearance}
        onComplete={() => setCheckingDevices(true)}
        value={appearance}
      />
    );
  }
  if (checkingDevices) {
    step = 3;
    content = (
      <div className="permissions">
        <h2>Check your devices</h2>
        <StepPermissions
          onComplete={() => {
            setOpening(true);
            onComplete();
          }}
          opening={opening}
        />
        <button
          className="device-check-back"
          disabled={opening}
          onClick={() => setCheckingDevices(false)}
          type="button"
        >
          Back to appearance
        </button>
      </div>
    );
  }
  return (
    <AuthSteps step={step} vertical>
      {content}
    </AuthSteps>
  );
}
