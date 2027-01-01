import "./styles/globals.css";
import { invoke } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import type { OverlayWindowParams } from "./features/meetings/overlay/window";
import { OverlayPage } from "./routes/overlay";

const root = createRoot(document.getElementById("root") as HTMLElement);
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
