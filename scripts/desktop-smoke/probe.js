// Included only in the disposable test copy. Never imported by the shipped app.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  closeOverlayWindow,
  createOverlayWindow,
} from "./features/meetings/overlay/window";

const control = import.meta.env.VITE_CONTROL_URL;
const report = (result) =>
  fetch(`${control}/probe`, { method: "POST", body: result });
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
async function until(check, label, attempts = 150) {
  for (let i = 0; i < attempts; i++) {
    const value = await check();
    if (value) {
      return value;
    }
    await pause();
  }
  throw new Error(`Timed out waiting for ${label}`);
}
function fill(selector, value) {
  const input = document.querySelector(selector);
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  ).set;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
async function signIn() {
  fill("#login-email", "fixture@example.invalid");
  fill("#login-password", "fixture-only");
  await pause();
  const submit = document.querySelector('form button[type="submit"]');
  submit.click();
  await until(
    () => document.querySelector('form [role="alert"]') && !submit.disabled,
    "retry after failed sign-in"
  );
  await report("retry-login");
  submit.click();
  await until(
    () =>
      location.pathname === "/onboarding" &&
      document.body.innerText.includes("Choose your organization"),
    "authenticated organization setup"
  );
  await report("onboarding");
}
async function main() {
  await report(`starting ${document.visibilityState}`);
  const retry = await until(
    () =>
      Array.from(document.querySelectorAll('[role="alert"] button')).find(
        (item) => item.textContent === "Try again"
      ),
    "offline recovery",
    300
  );
  await report("offline");
  retry.click();
  const button = await until(
    () =>
      location.pathname === "/welcome" &&
      document.querySelector("#root button:not(:disabled)"),
    "welcome"
  );
  button.click();
  await until(() => document.querySelector("#login-email"), "login form");
  await report("login");
  await signIn();
  for (const id of ["alpha", "bravo"]) {
    await createOverlayWindow({
      sessionId: id,
      userId: "synthetic",
      clientName: "Test client",
      meetingTitle: `Test meeting ${id}`,
      role: "host",
      startedAt: Date.now(),
    });
    await until(
      async () => (await fetch(`${control}/observed/${id}`)).ok,
      `overlay ${id}`
    );
    await closeOverlayWindow();
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    await until(
      async () => !(await WebviewWindow.getByLabel("meeting-overlay")),
      "overlay close"
    );
  }
  await report("passed");
}
async function overlay() {
  if (location.search || location.hash) {
    throw new Error("Unexpected overlay URL data");
  }
  const { sessionId } = await invoke("overlay_snapshot");
  await until(
    () =>
      document.body.innerText.includes(`Test meeting ${sessionId}`) &&
      document.querySelector('[aria-label="Expand to panel"]'),
    "overlay contents"
  );
  let rejected = false;
  try {
    await invoke("audio_capture_list_devices");
  } catch {
    rejected = true;
  }
  if (!rejected) {
    throw new Error("Overlay could list devices");
  }
  await report(sessionId);
}
const test = getCurrentWindow().label === "main" ? main : overlay;
test().catch((error) => report(`failed ${String(error)}`));
