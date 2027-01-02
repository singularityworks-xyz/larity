// Included only in the disposable test copy. Never imported by the shipped app.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  closeOverlayWindow,
  createOverlayWindow,
} from "./features/meetings/overlay/window";

async function verifyBriefPdf() {
  const { renderBriefPdf } = await import(
    "./features/meetings/review/render-brief-pdf"
  );
  const pdf = await renderBriefPdf(
    "Native review fixture",
    "Fixture workspace",
    [
      {
        heading: "Summary",
        items: [{ label: "A real PDF generated off the UI thread." }],
        prose: true,
      },
    ]
  );
  if (
    pdf.length < 1000 ||
    new TextDecoder().decode(pdf.subarray(0, 5)) !== "%PDF-"
  ) {
    throw new Error("Native brief export did not render a PDF");
  }
  await report("brief-pdf");
}

const control = import.meta.env.VITE_CONTROL_URL;
const report = (result) =>
  fetch(`${control}/probe`, { method: "POST", body: result });
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
// DOM mutations avoid adding a polling interval to measured response times.
function whenRendered(check, label) {
  return new Promise((resolve, reject) => {
    function cleanup() {
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener("focusin", inspect);
      document.removeEventListener("scroll", inspect, true);
      window.removeEventListener("focus", inspect);
    }
    function inspect() {
      const value = check();
      if (value) {
        cleanup();
        resolve(value);
      }
    }
    const observer = new MutationObserver(inspect);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${label}`));
    }, 30_000);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    document.addEventListener("focusin", inspect);
    document.addEventListener("scroll", inspect, true);
    window.addEventListener("focus", inspect);
    inspect();
  });
}
async function until(check, label) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) {
      return value;
    }
    await pause();
  }
  throw new Error(`Timed out waiting for ${label}`);
}
function currentControl(selector) {
  return Array.from(document.querySelectorAll(selector)).find(
    (element) => !element.closest("[inert]")
  );
}
function fill(selector, value) {
  const input = currentControl(selector);
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  ).set;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function searchTranscript(value) {
  const selector = '[aria-label="Search transcript"]';
  currentControl(selector).focus({ preventScroll: true });
  fill(selector, value);
}
async function signIn() {
  fill('form input[autocomplete="email"]', "fixture@example.invalid");
  fill('form input[autocomplete="current-password"]', "fixture-only");
  await pause();
  const submit = currentControl('form button[type="submit"]');
  submit.click();
  await until(
    () => currentControl('form [role="alert"]') && !submit.disabled,
    "retry after failed sign-in"
  );
  await report("retry-login");
  submit.click();
}
async function register() {
  document.querySelector('a[href="/register"]').click();
  await until(
    () => currentControl('form input[autocomplete="name"]'),
    "registration"
  );
  fill('form input[autocomplete="name"]', "Test User");
  fill('form input[autocomplete="email"]', "fixture@example.invalid");
  fill('form input[placeholder="At least 8 characters"]', "fixture-only");
  fill("form label:last-of-type input", "fixture-only");
  await pause();
  currentControl('form button[type="submit"]').click();
  await until(
    () => currentControl('form input[placeholder="Studio North"]'),
    "register organization"
  );
  fill('form input[placeholder="Studio North"]', "Taken");
  await pause();
  const submit = await until(
    () => currentControl('form button[type="submit"]:enabled'),
    "valid registration"
  );
  submit.click();
  await until(
    () =>
      currentControl('form [role="alert"]')?.textContent.includes(
        "Your account is ready"
      ),
    "membership retry"
  );
}

async function setup() {
  if (import.meta.env.VITE_SMOKE_REGISTER === "1") {
    await register();
  } else {
    await signIn();
  }
  await until(
    () =>
      location.pathname === "/onboarding" &&
      document.body.innerText.includes("Your organization"),
    "authenticated organization setup"
  );
  await report("onboarding");
  fill("form input", "Fixture Workspace");
  await pause();
  currentControl('form button[type="submit"]').click();
  const appearance = await until(
    () =>
      document.body.innerText.includes("Make Larity yours") &&
      Array.from(document.querySelectorAll("main button")).find(
        (button) =>
          !button.closest("[inert]") && button.textContent.trim() === "Continue"
      ),
    "appearance setup"
  );
  appearance.click();
  const skip = await until(
    () =>
      document.body.innerText.includes("Check your devices") &&
      Array.from(document.querySelectorAll("main button")).find(
        (button) =>
          !button.closest("[inert]") &&
          button.textContent.trim() === "Skip for now"
      ),
    "optional device setup"
  );
  skip.click();
  await until(() => location.pathname === "/home", "workspace after setup");
  await report("devices");
}
async function measureScrollFrames(scroller) {
  return await new Promise((resolve) => {
    const intervals = [];
    let previous;
    let frame;
    function finish(p95) {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      resolve(p95);
    }
    function onVisibilityChange() {
      if (document.hidden) {
        finish(undefined);
      }
    }
    function measure(now) {
      if (previous !== undefined) {
        intervals.push(now - previous);
      }
      if (intervals.length === 36) {
        intervals.sort((a, b) => a - b);
        const p95 = intervals[Math.ceil(intervals.length * 0.95) - 1];
        finish(Math.round(p95 * 10) / 10);
        return;
      }
      previous = now;
      scroller.scrollTop += 160;
      frame = requestAnimationFrame(measure);
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    frame = requestAnimationFrame(measure);
    onVisibilityChange();
  });
}

async function verifyLargeTranscript() {
  const start = performance.now();
  history.pushState(
    null,
    "",
    "/meeting-post/00000000-0000-4000-8000-000000000001"
  );
  window.dispatchEvent(new PopStateEvent("popstate"));
  const first = await whenRendered(
    () => document.querySelector('[data-turn="0"]'),
    "first transcript row"
  );
  const openMs = Math.round(performance.now() - start);
  if (
    !(
      first.textContent.includes("Transcript turn 0") &&
      document.body.innerText.includes("50000 results")
    )
  ) {
    throw new Error("Review did not render the first page and full turn count");
  }
  const rows = () =>
    document.querySelectorAll(".review-turn[data-turn]").length;
  const mounted = rows();
  if (mounted === 0 || mounted > 60) {
    throw new Error(`Unexpected mounted transcript rows ${mounted}`);
  }
  const reviewScrollFrameP95 = await measureScrollFrames(
    document.querySelector(".review-lines")
  );
  if (rows() > 60) {
    throw new Error("Scrolling exceeded the mounted row budget");
  }
  const searchStart = performance.now();
  searchTranscript("Final transcript sentinel");
  await whenRendered(
    () => document.querySelector('[data-turn="49999"]'),
    "last turn search"
  );
  const searchMs = Math.round(performance.now() - searchStart);
  if (rows() !== 1) {
    throw new Error("Search should return exactly one turn");
  }
  const timeline = document.querySelector(".review-bars");
  const box = timeline.getBoundingClientRect();
  timeline.focus({ preventScroll: true });
  const seekStart = performance.now();
  timeline.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      detail: 1,
      clientX: Math.ceil(box.right),
      clientY: box.top + box.height / 2,
    })
  );
  await whenRendered(() => {
    const target = document.querySelector('[data-turn="49999"]');
    if (!target || currentControl('[aria-label="Search transcript"]').value) {
      return false;
    }
    const viewport = target.closest(".review-lines").getBoundingClientRect();
    const row = target.getBoundingClientRect();
    return row.bottom > viewport.top && row.top < viewport.bottom;
  }, "timeline target in the transcript viewport").catch(async (error) => {
    const transcriptList = document.querySelector(".review-lines");
    await report(
      `timeline state ${JSON.stringify({
        hidden: document.hidden,
        focused: document.hasFocus(),
        scrollTop: transcriptList.scrollTop,
        scrollHeight: transcriptList.scrollHeight,
        height: transcriptList.clientHeight,
        rows: Array.from(
          transcriptList.querySelectorAll("[data-turn]"),
          (row) => row.dataset.turn
        ),
        search: currentControl('[aria-label="Search transcript"]').value,
      })}`
    );
    throw error;
  });
  const seekMs = Math.round(performance.now() - seekStart);
  if (rows() > 60) {
    throw new Error("Timeline seek exceeded the mounted row budget");
  }
  await report(
    `review timings ${JSON.stringify({ reviewOpen: openMs, reviewSearch: searchMs, reviewSeek: seekMs, reviewMounted: mounted, reviewScrollFrameP95 })}`
  );
  searchTranscript("Transcript turn");
  await whenRendered(
    () =>
      document.body.innerText.includes("49999 results") &&
      document.querySelector('[data-turn="0"]'),
    "full count for filtered results"
  );
  const scroller = await until(() => {
    const list = document.querySelector(".review-lines");
    return list?.scrollHeight > 1_000_000 ? list : null;
  }, "full filtered scroll range");
  // Drive a scrollbar jump and notify the same scroll listener that handles
  // native input. Some embedded WebViews coalesce programmatic scroll events.
  const destination = scroller.scrollHeight * 0.35;
  scroller.scrollTop = destination;
  scroller.dispatchEvent(new Event("scroll"));
  await report(
    `filtered scroll ${JSON.stringify({
      destination,
      offset: scroller.scrollTop,
      totalHeight: scroller.scrollHeight,
      hidden: document.hidden,
    })}`
  );
  await whenRendered(
    () =>
      Array.from(document.querySelectorAll(".review-turn[data-turn]")).some(
        (row) => Number(row.dataset.turn) > 10_000
      ),
    "deep filtered results"
  );
  if (!document.body.innerText.includes("49999 results") || rows() > 60) {
    throw new Error("Filtered scrolling lost the result count or row budget");
  }
}

async function main() {
  await report("started");
  if (import.meta.env.VITE_SMOKE_REVIEW_ONLY === "1") {
    await until(
      () => location.pathname === "/home" && document.querySelector("main"),
      "review fixture workspace"
    );
    await verifyLargeTranscript();
    await verifyBriefPdf();
    await report("passed");
    return;
  }
  const retry = await whenRendered(
    () =>
      Array.from(document.querySelectorAll('[role="alert"] button')).find(
        (item) => item.textContent === "Try again"
      ),
    "offline recovery"
  );
  await report("offline");
  retry.click();
  const button = await until(
    () =>
      location.pathname === "/welcome" &&
      document.querySelector("#root button.begin:not(:disabled)"),
    "welcome"
  );
  button.click();
  await until(
    () => currentControl('form input[autocomplete="current-password"]'),
    "login form"
  );
  await report("login");
  await setup();
  for (const id of ["alpha", "bravo"]) {
    await report(`open-${id}`);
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
      async () =>
        !(
          (await WebviewWindow.getByLabel("meeting-overlay")) ||
          (await WebviewWindow.getByLabel("meeting-pill"))
        ),
      "overlay close"
    );
  }
  await invoke("focus_meeting_panel");
  await verifyLargeTranscript();
  await verifyBriefPdf();
  await report("passed");
}
async function overlay() {
  if (location.search || location.hash) {
    throw new Error("Unexpected overlay URL data");
  }
  if (getCurrentWindow().label === "meeting-pill") {
    const pill = await whenRendered(
      () => document.querySelector(".island"),
      "compact pill"
    );
    await until(() => getCurrentWindow().isVisible(), "visible pill");
    await report("overlay-pill-visible");
    pill.click();
    return;
  }
  const { sessionId } = await invoke("overlay_snapshot");
  await whenRendered(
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
  await until(() => getCurrentWindow().isVisible(), "open panel");
  await report("overlay-panel-visible");
  const { emitTo } = await import("@tauri-apps/api/event");
  await emitTo("meeting-overlay", "island:toggle");
  await until(
    async () => !(await getCurrentWindow().isVisible()),
    "click-through empty stack"
  );
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const pill = await WebviewWindow.getByLabel("meeting-pill");
  if (!(pill && (await pill.isVisible()))) {
    throw new Error("Pill hidden with stack");
  }
  await emitTo("meeting-overlay", "overlay:snapshot", {
    sessionId,
    topic: null,
    participants: [],
    commitmentIds: [],
    constraintCount: 0,
    captureActive: true,
    alerts: [1, 2, 3].map((id) => ({
      id: String(id),
      title: "Reminder",
      category: "policy_violation",
      severity: "high",
      timestamp: Date.now() + id,
      message: `Approval ${id}`,
    })),
  });
  await until(
    async () =>
      (await getCurrentWindow().isVisible()) &&
      document.querySelectorAll(".island-notice").length === 2,
    "two visible notices"
  );
  document.querySelector('[aria-label="Dismiss alert"]').click();
  await whenRendered(
    () => document.body.innerText.includes("Approval 3"),
    "queued alert"
  );
  for (const button of document.querySelectorAll(
    '[aria-label="Dismiss alert"]'
  )) {
    button.click();
  }
  await until(
    async () => !(await getCurrentWindow().isVisible()),
    "dismissed stack hidden"
  );
  await report(sessionId);
}
const test = getCurrentWindow().label === "main" ? main : overlay;
test().catch((error) => report(`failed ${String(error)}`));
