import type { CSSProperties } from "react";
import { type Appearance, palettes } from "../auth/appearance";
import { headerGradients } from "./header-gradients";

export function workspaceThemeStyle(appearance: Appearance): CSSProperties {
  const [paper, highlight, accent, pigment, ink] = palettes[appearance.palette];
  return {
    "--workspace-header-gradient": headerGradients[appearance.palette],
    "--workspace-hero-strength": appearance.gradient / 100,
    "--workspace-hero-grain": appearance.grain / 1100,
    "--workspace-paper": `#${paper}`,
    "--workspace-pigment": `#${pigment}`,
    "--workspace-accent": `#${accent}`,
    "--workspace-highlight": `#${highlight}`,
    "--workspace-ink-pigment": `#${ink}`,
  } as CSSProperties;
}
