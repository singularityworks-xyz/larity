import "./styles/globals.css";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createRoot } from "react-dom/client";
import { Island } from "./features/meetings/overlay/island";
import type { OverlayWindowParams } from "./features/meetings/overlay/window";
import { OverlayPage } from "./routes/overlay";
import "./features/meetings/overlay/island.css";
document.documentElement.classList.add("island-window");
const root = createRoot(document.getElementById("root") as HTMLElement);
if (getCurrentWindow().label === "meeting-pill") {
  root.render(<Island />);
} else {
  invoke<OverlayWindowParams>("overlay_snapshot")
    .then((params) => {
      root.render(<OverlayPage params={params} />);
    })
    .catch(() =>
      root.render(
        <p role="alert">
          Unable to open the overlay. Return to the main meeting window.
        </p>
      )
    );
}
