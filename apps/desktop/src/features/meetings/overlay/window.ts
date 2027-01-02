import { invoke } from "@tauri-apps/api/core";

import { createLogger } from "../../../lib/logger";

const OVERLAY_LABEL = "meeting-overlay";
const logger = createLogger("overlay-window");

export interface OverlayWindowParams {
  clientName: string;
  meetingTitle: string;
  role: string;
  sessionId: string;
  startedAt: number;
  userId: string;
}

export async function createOverlayWindow(
  params: OverlayWindowParams
): Promise<void> {
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const existing = await WebviewWindow.getByLabel(OVERLAY_LABEL);
    if (existing) {
      await existing.emitTo(OVERLAY_LABEL, "island:open");
      return;
    }
    await invoke("create_overlay_window", { params });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error("Overlay creation failed", { message: errMsg });
    throw error;
  }
}

export async function closeOverlayWindow(): Promise<void> {
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const existing = await WebviewWindow.getByLabel(OVERLAY_LABEL);
    if (existing) {
      await existing.close();
    }
  } catch {
    // window may already be closed
  }
}

// Serialize native mutations so a slow show cannot overtake a later hide.
let pending = Promise.resolve();
export function fit(height: number, expanded = false) {
  pending = pending
    .then(() =>
      invoke<void>("fit_meeting_overlay", {
        expanded,
        height: Math.ceil(height),
      })
    )
    .catch((error) =>
      logger.error("Could not position meeting overlay", {
        message: String(error),
      })
    );
}
