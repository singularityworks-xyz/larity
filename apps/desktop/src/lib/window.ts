import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  currentMonitor,
  getCurrentWindow,
  LogicalSize,
  PhysicalPosition,
} from "@tauri-apps/api/window";

const intro = new LogicalSize(360, 460);
const auth = new LogicalSize(400, 640);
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
  | { progress: number | null; initial: boolean; done: boolean }
  | undefined;
let resizing = false;
let portrait = true;
let anchor: Anchor | undefined;
let captureAnchor = true;
let lastSize: LogicalSize | undefined;

export function sizeAuthWindow(
  progress: number | null,
  initial = false,
  done = true
) {
  if (!isTauri()) {
    return;
  }
  pending = { progress, initial: initial || Boolean(pending?.initial), done };
  if (!resizing) {
    flushWindowSize();
  }
}

async function flushWindowSize() {
  resizing = true;
  const win = getCurrentWindow();
  try {
    while (pending) {
      const { progress, initial, done } = pending;
      pending = undefined;
      try {
        await resizeWindow(win, progress, initial, done);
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
  done: boolean
) {
  if (progress === null) {
    if (portrait) {
      portrait = false;
      anchor = undefined;
      captureAnchor = true;
      lastSize = undefined;
      await win.setSize(workspace);
      await win.setMinSize(workspaceMinimum);
      await win.center().catch(() => undefined);
    }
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
  const size = new LogicalSize(
    Math.round(intro.width + (auth.width - intro.width) * progress),
    Math.round(intro.height + (auth.height - intro.height) * progress)
  );
  if (initial || entering) {
    anchor = undefined;
    captureAnchor = true;
    await win.setSize(size);
    if (entering || progress !== 0) {
      await win.center().catch(() => undefined);
    }
  } else if (
    size.width !== lastSize?.width ||
    size.height !== lastSize.height
  ) {
    await applyAuthFrame(win, size);
  }
  lastSize = size;
  if (done) {
    anchor = undefined;
    captureAnchor = true;
  }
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
