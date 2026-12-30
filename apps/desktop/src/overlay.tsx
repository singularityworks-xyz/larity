import "./styles/globals.css";
import { invoke } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "./components/theme-provider";
import type { OverlayWindowParams } from "./features/meetings/overlay/window";
import { OverlayPage } from "./routes/overlay";

const root = createRoot(document.getElementById("root") as HTMLElement);
invoke<OverlayWindowParams>("overlay_snapshot")
  .then((params) => {
    root.render(
      <ThemeProvider>
        <OverlayPage params={params} />
      </ThemeProvider>
    );
  })
  .catch(() =>
    root.render(
      <p role="alert">
        Unable to open the overlay. Return to the main meeting window.
      </p>
    )
  );
