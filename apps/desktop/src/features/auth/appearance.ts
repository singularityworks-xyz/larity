export const palettes = {
  Eucalyptus: ["F4F3E3", "C9E674", "458C56", "1E9796", "092A28"],
  "Yuzu Grove": ["FAF5D9", "FFE599", "B6A355", "B3BB70", "46532E"],
  "Apricot Tea": ["FFF2DA", "F9D593", "C37855", "E9AA7E", "703F33"],
  "Wild Rose": ["FFF1E9", "FFCDBA", "BA7680", "D59095", "683C50"],
  Iris: ["F6F1FC", "F1C5D8", "A57EAA", "A497D4", "483E69"],
  "Kyoto Dusk": ["F7EFE4", "FFC28E", "B57A68", "849BB2", "283952"],
  Rainwashed: ["F4F7FA", "C4D9ED", "6586A5", "85AFCB", "28455D"],
  "Sea Glass": ["F2F6EA", "B9E6DF", "50999F", "8FBFA9", "204D52"],
} as const;

export interface Appearance {
  gradient: number;
  grain: number;
  mode: "light" | "dark";
  palette: keyof typeof palettes;
}

export const defaultAppearance: Appearance = {
  palette: "Eucalyptus",
  mode: "light",
  gradient: 100,
  grain: 50,
};

const storageKey = "larity.appearance";
let current: { appearance: Appearance; frame?: string } | undefined;

export function readAppearance(): typeof current {
  if (current) {
    return current;
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    const appearance = saved?.appearance as Appearance | undefined;
    if (
      appearance &&
      Object.keys(palettes).includes(appearance.palette) &&
      ["light", "dark"].includes(appearance.mode) &&
      [appearance.gradient, appearance.grain].every(
        (n) => Number.isFinite(n) && n >= 0 && n <= 100
      )
    ) {
      current = {
        appearance,
        frame:
          typeof saved.frame === "string" &&
          (saved.frame.startsWith("data:image/jpeg;base64,") ||
            saved.frame.startsWith("data:image/png;base64,"))
            ? saved.frame
            : undefined,
      };
    }
  } catch {
    // A preference must never prevent authentication or opening Home.
  }
  return current;
}

export function saveAppearance(appearance: Appearance, frame?: string) {
  current = { appearance, frame };
  try {
    localStorage.setItem(storageKey, JSON.stringify(current));
  } catch {
    // Keep the selected appearance for the current window.
  }
}
