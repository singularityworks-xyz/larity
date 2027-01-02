import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  currentMonitor,
  getCurrentWindow,
  LogicalSize,
  PhysicalPosition,
} from "@tauri-apps/api/window";

const intro = new LogicalSize(360, 460);
const auth = new LogicalSize(460, 700);
const setup = new LogicalSize(520, 760);
const workspace = new LogicalSize(1200, 750);
const workspaceMinimum = new LogicalSize(640, 480);

interface Anchor {
  bottom: number;
  centerX: number;
  scale: number;
  top: number;
  workTop: number;
}

export function anchoredPosition(
  anchor: Anchor,
  width: number,
  height: number
) {
  return new PhysicalPosition(
    Math.round(anchor.centerX - width / 2),
    Math.round(
      Math.max(anchor.workTop, Math.min(anchor.top, anchor.bottom - height))
    )
  );
}

let pending:
  | { progress: number | null; initial: boolean; done: boolean; setup: boolean }
  | undefined;
let resizing = false;
let portrait = true;
let anchor: Anchor | undefined;
let captureAnchor = true;
let lastSize: LogicalSize | undefined;

export function sizeAuthWindow(
  progress: number | null,
  initial = false,
  done = true,
  showingSetup = false
) {
  if (!isTauri()) {
    return;
  }
  pending = {
    progress,
    initial: initial || Boolean(pending?.initial),
    done,
    setup: showingSetup,
  };
  if (!resizing) {
    flushWindowSize();
  }
}

async function flushWindowSize() {
  resizing = true;
  const win = getCurrentWindow();
  try {
    while (pending) {
      const { progress, initial, done, setup: showingSetup } = pending;
      pending = undefined;
      try {
        await resizeWindow(win, progress, initial, done, showingSetup);
      } catch (error) {
        console.warn("Could not resize the Larity window", error);
      }
    }
  } finally {
    resizing = false;
  }
}

async function resizeWindow(
  win: ReturnType<typeof getCurrentWindow>,
  progress: number | null,
  initial: boolean,
  done: boolean,
  showingSetup: boolean
) {
  if (progress === null) {
    await openWorkspaceWindow(win);
    return;
  }

  const entering = !portrait;
  if (entering) {
    if (await win.isMaximized()) {
      await win.unmaximize();
    }
    await win.setMinSize(intro);
    portrait = true;
  }
  const requested = showingSetup ? setup : auth;
  const size = new LogicalSize(
    Math.round(intro.width + (requested.width - intro.width) * progress),
    Math.round(intro.height + (requested.height - intro.height) * progress)
  );
  if (initial || entering) {
    anchor = undefined;
    captureAnchor = true;
    lastSize = await fitToMonitor(size);
    await win.setSize(lastSize);
    if (entering || progress !== 0) {
      await win.center().catch(() => undefined);
    }
  } else if (
    size.width !== lastSize?.width ||
    size.height !== lastSize.height
  ) {
    if (done && lastSize && progress === 1) {
      lastSize = await animateFrame(
        win,
        lastSize,
        await fitToMonitor(size),
        300
      );
    } else {
      lastSize = await applyAuthSize(win, size, done);
    }
  }
  if (done) {
    anchor = undefined;
    captureAnchor = true;
  }
}

async function openWorkspaceWindow(win: ReturnType<typeof getCurrentWindow>) {
  if (!portrait) {
    return;
  }
  if (lastSize) {
    await expandToWorkspace(win, lastSize);
  } else {
    await win.setSize(await fitToMonitor(workspace));
    await win.center().catch(() => undefined);
  }
  portrait = false;
  anchor = undefined;
  captureAnchor = true;
  lastSize = undefined;
  await win.setMinSize(workspaceMinimum);
}

let authWorkArea: LogicalSize | undefined;

async function readMonitorBounds() {
  const monitor = await currentMonitor().catch(() => null);
  if (!monitor) {
    return;
  }
  return new LogicalSize(
    Math.floor(monitor.workArea.size.width / monitor.scaleFactor),
    Math.floor(monitor.workArea.size.height / monitor.scaleFactor)
  );
}

function fitSize(size: LogicalSize, bounds?: LogicalSize) {
  return new LogicalSize(
    Math.min(size.width, bounds?.width ?? size.width),
    Math.min(size.height, bounds?.height ?? size.height)
  );
}

async function fitToMonitor(size: LogicalSize) {
  authWorkArea = await readMonitorBounds();
  return fitSize(size, authWorkArea);
}

async function applyAuthSize(
  win: ReturnType<typeof getCurrentWindow>,
  size: LogicalSize,
  done: boolean
) {
  const target = done ? await fitToMonitor(size) : fitSize(size, authWorkArea);
  await applyAuthFrame(win, target);
  return target;
}

async function expandToWorkspace(
  win: ReturnType<typeof getCurrentWindow>,
  from: LogicalSize
) {
  await animateFrame(win, from, await fitToMonitor(workspace), 460);
}

function nextWindowFrame() {
  return new Promise<number | null>((resolve) => {
    function settle(time: number | null) {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      resolve(time);
    }
    function onVisibilityChange() {
      if (document.hidden) {
        settle(null);
      }
    }
    const frame = requestAnimationFrame(settle);
    document.addEventListener("visibilitychange", onVisibilityChange);
    onVisibilityChange();
  });
}

async function animateFrame(
  win: ReturnType<typeof getCurrentWindow>,
  from: LogicalSize,
  target: LogicalSize,
  duration: number
) {
  anchor = undefined;
  captureAnchor = true;
  if (
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    !navigator.platform.startsWith("Mac")
  ) {
    await applyAuthFrame(win, target);
    return target;
  }
  const start = performance.now();
  let current = from;
  while (!pending || (pending.progress === null && duration === 460)) {
    const now = await nextWindowFrame();
    const fraction = now === null ? 1 : Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - fraction) ** 3;
    const width = Math.round(from.width + (target.width - from.width) * eased);
    const height = Math.round(
      from.height + (target.height - from.height) * eased
    );
    if (width !== current.width || height !== current.height) {
      current = new LogicalSize(width, height);
      await applyAuthFrame(win, current);
    }
    if (fraction === 1) {
      break;
    }
  }
  return current;
}

async function applyAuthFrame(
  win: ReturnType<typeof getCurrentWindow>,
  size: LogicalSize
) {
  if (navigator.platform.startsWith("Mac")) {
    await invoke("resize_auth_frame", {
      width: size.width,
      height: size.height,
      captureAnchor,
    });
    captureAnchor = false;
    return;
  }
  if (!anchor) {
    anchor = await readAnchor(win);
  }
  await win.setSize(size);
  if (anchor) {
    const { scale } = anchor;
    await win
      .setPosition(
        anchoredPosition(anchor, size.width * scale, size.height * scale)
      )
      .catch(() => undefined);
  }
}

async function readAnchor(
  win: ReturnType<typeof getCurrentWindow>
): Promise<Anchor | undefined> {
  try {
    const [position, size, monitor, scale] = await Promise.all([
      win.outerPosition(),
      win.outerSize(),
      currentMonitor(),
      win.scaleFactor(),
    ]);
    const workArea = monitor?.workArea;
    return {
      scale,
      centerX: position.x + size.width / 2,
      top: position.y,
      bottom: workArea
        ? workArea.position.y + workArea.size.height
        : Number.POSITIVE_INFINITY,
      workTop: workArea?.position.y ?? Number.NEGATIVE_INFINITY,
    };
  } catch {
    // Wayland compositors may provide no coordinates for client windows.
    return;
  }
}
