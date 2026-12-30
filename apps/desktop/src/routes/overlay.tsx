import { useEffect } from "react";
import { OverlayShell } from "../features/meetings/overlay/overlay-shell";
import type { OverlayWindowParams } from "../features/meetings/overlay/window";

export function OverlayPage({ params }: { params: OverlayWindowParams }) {
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    return () => {
      document.documentElement.style.background = "";
      document.body.style.background = "";
    };
  }, []);

  return (
    <div className="h-screen w-screen overflow-hidden bg-transparent">
      <OverlayShell params={params} />
    </div>
  );
}
