import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { cx } from "../lib/ui";

async function minimize() {
  try {
    await getCurrentWindow().minimize();
  } catch {
    // Window controls only work in Tauri context
  }
}

async function maximize() {
  try {
    const win = getCurrentWindow();
    const isMaximized = await win.isMaximized();
    if (isMaximized) {
      await win.unmaximize();
    } else {
      await win.maximize();
    }
  } catch {
    // Window controls only work in Tauri context
  }
}

async function close() {
  try {
    await getCurrentWindow().close();
  } catch {
    // Window controls only work in Tauri context
  }
}

async function toggleFullscreen() {
  if (!isTauri()) {
    return;
  }
  const win = getCurrentWindow();
  await win.setFullscreen(!(await win.isFullscreen()));
}

function TrafficLights({ fullscreen }: { fullscreen: boolean }) {
  const [option, setOption] = useState(false);
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      setOption(event.altKey);
      if (
        event.type !== "keydown" ||
        !event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.repeat
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (event.ctrlKey && key === "f") {
        event.preventDefault();
        toggleFullscreen();
      } else if (!event.ctrlKey && key === "w") {
        event.preventDefault();
        close();
      } else if (!event.ctrlKey && key === "m" && !fullscreen) {
        event.preventDefault();
        minimize();
      }
    }
    const reset = () => setOption(false);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("keyup", handleKey);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("keyup", handleKey);
      window.removeEventListener("blur", reset);
    };
  }, [fullscreen]);
  const dot =
    "grid size-3 place-items-center rounded-full active:brightness-90";
  const glyph =
    "opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100";
  const fullscreenGlyph = fullscreen
    ? "M3.5 3.5H0L3.5 0ZM4.5 4.5H8L4.5 8Z"
    : "M.5.5H6L.5 6ZM7.5 7.5H2L7.5 2Z";
  const zoom = option && !fullscreen;
  const label = fullscreen ? "Exit Full Screen" : "Enter Full Screen";
  return (
    <div className="window-traffic-lights group mr-4 flex gap-2 [-webkit-app-region:no-drag] [app-region:no-drag]">
      <button
        aria-label="Close"
        className={cx(dot, "bg-[#ff5f57]")}
        onClick={close}
        type="button"
      >
        <X className={glyph} color="#740c06" size={10} strokeWidth={3} />
      </button>
      <button
        aria-label="Minimize"
        className={cx(dot, "bg-[#febc2e] disabled:bg-black/15")}
        disabled={fullscreen}
        onClick={minimize}
        type="button"
      >
        {!fullscreen && (
          <Minus className={glyph} color="#805300" size={10} strokeWidth={3} />
        )}
      </button>
      <button
        aria-label={zoom ? "Zoom" : label}
        className={cx(dot, "bg-[#28c840]")}
        onClick={(event) =>
          event.altKey && !fullscreen ? maximize() : toggleFullscreen()
        }
        type="button"
      >
        <svg
          aria-hidden="true"
          className={glyph}
          fill="#005d10"
          height="8"
          viewBox="0 0 8 8"
          width="8"
        >
          <path
            d={
              zoom
                ? "M3.3 0h1.4v3.3H8v1.4H4.7V8H3.3V4.7H0V3.3h3.3Z"
                : fullscreenGlyph
            }
          />
        </svg>
      </button>
    </div>
  );
}

export function TitleBar({
  children,
  portrait = false,
}: {
  children?: ReactNode;
  portrait?: boolean;
}) {
  const mac = navigator.platform.startsWith("Mac");
  const windows = navigator.platform.startsWith("Win");
  const customPlatform = windows ? "windows" : "linux";
  const [fullscreen, setFullscreen] = useState(false);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }
    const win = getCurrentWindow();
    let disposed = false;
    const refreshWindowState = () => {
      (mac ? win.isFullscreen() : win.isMaximized())
        .then((value) => {
          if (!disposed) {
            if (mac) {
              setFullscreen(value);
            } else {
              setMaximized(value);
            }
          }
        })
        .catch(() => undefined);
    };
    refreshWindowState();
    const listener = win.onResized(refreshWindowState);
    return () => {
      disposed = true;
      listener.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [mac]);

  const titleBarButtonClass = cx(
    "grid shrink-0 cursor-pointer place-items-center border-0 p-0 text-neutral-700 transition-colors duration-150 [-webkit-app-region:no-drag] [app-region:no-drag]",
    windows
      ? "h-full w-[46px] rounded-none bg-transparent hover:bg-black/5 active:bg-black/10"
      : "size-7 rounded-full bg-black/5 hover:bg-black/10 active:bg-black/15"
  );
  const MaximizeIcon = maximized ? Copy : Square;
  const maximizeLabel = maximized ? "Restore window" : "Maximize";

  return (
    <header
      className="window-titlebar fixed inset-x-0 top-0 z-[9999] flex h-9 select-none items-center justify-between bg-transparent pl-4 [-webkit-user-select:none]"
      data-tauri-drag-region
      data-window-platform={mac ? "macos" : customPlatform}
    >
      {mac && <TrafficLights fullscreen={fullscreen} />}
      <div className="flex flex-1 items-center gap-3" data-tauri-drag-region>
        {!portrait && (
          <span className="font-['Share_Tech_Mono','Courier_New',monospace] font-normal text-neutral-700 text-xs tracking-[0.22em]">
            LARITY
          </span>
        )}
        {children}
      </div>

      {!mac && (
        <fieldset
          aria-label="Window controls"
          className={cx(
            "flex h-full",
            windows ? "items-stretch" : "items-center gap-1 pr-1.5"
          )}
        >
          <button
            aria-label="Minimize"
            className={titleBarButtonClass}
            onClick={minimize}
            title="Minimize"
            type="button"
          >
            <Minus size={windows ? 11 : 14} strokeWidth={1.5} />
          </button>
          <button
            aria-label={maximizeLabel}
            className={titleBarButtonClass}
            onClick={maximize}
            title={maximizeLabel}
            type="button"
          >
            <MaximizeIcon size={windows ? 10 : 12} strokeWidth={1.5} />
          </button>
          <button
            aria-label="Close"
            className={cx(
              titleBarButtonClass,
              windows &&
                "hover:bg-[#c42b1c] hover:text-white active:bg-[#b52416]"
            )}
            onClick={close}
            title="Close"
            type="button"
          >
            <X size={windows ? 11 : 14} strokeWidth={1.5} />
          </button>
        </fieldset>
      )}
    </header>
  );
}
