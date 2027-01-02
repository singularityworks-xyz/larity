import { invoke } from "@tauri-apps/api/core";
import { type PointerEvent, useRef } from "react";
import { createLogger } from "../../../lib/logger";

const logger = createLogger("pill-drag");

interface Grip {
  gripX: number;
  gripY: number;
}

// Let the OS sample the cursor. WebKit and Chromium can disagree on the
// direction of screenY. Keep at most one native update in flight.
function createMover() {
  let next: Grip | null = null;
  let pending = false;
  return async (grip: Grip) => {
    next = grip;
    if (pending) {
      return;
    }
    pending = true;
    try {
      while (next) {
        const current = next;
        next = null;
        await invoke("move_meeting_overlay", { ...current });
      }
    } catch (error) {
      logger.error("Could not move overlay", { message: String(error) });
    } finally {
      pending = false;
    }
  };
}

type PillPointer = PointerEvent<HTMLButtonElement>;
export function usePillDrag(toggle: () => void) {
  const move = useRef(createMover());
  const origin = useRef<{
    grip: Grip;
    id: number;
    x: number;
    y: number;
  } | null>(null);
  const dragged = useRef(false);

  function track(event: PillPointer) {
    const start = origin.current;
    if (!start || event.pointerId !== start.id) {
      return;
    }
    const dx = Math.round(event.screenX) - start.x;
    const dy = Math.round(event.screenY) - start.y;
    if (!dragged.current && Math.hypot(dx, dy) < 4) {
      return;
    }
    dragged.current = true;
    move.current(start.grip);
  }

  return {
    onPointerDown(event: PillPointer) {
      if (!event.isPrimary || event.button !== 0) {
        return;
      }
      dragged.current = false;
      origin.current = {
        grip: {
          gripX: event.clientX - window.innerWidth / 2,
          gripY: event.clientY,
        },
        id: event.pointerId,
        x: Math.round(event.screenX),
        y: Math.round(event.screenY),
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: track,
    onPointerUp(event: PillPointer) {
      track(event);
      if (event.pointerId === origin.current?.id) {
        origin.current = null;
      }
    },
    onLostPointerCapture(event: PillPointer) {
      if (event.pointerId === origin.current?.id) {
        origin.current = null;
      }
    },
    onClick(event: React.MouseEvent) {
      if (!dragged.current || event.detail === 0) {
        toggle();
      }
    },
  };
}
