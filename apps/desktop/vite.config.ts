import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode, command, isPreview }) => {
  const previewUI = command === "serve" && !isPreview && mode === "ui";
  const host = process.env.TAURI_DEV_HOST;
  const env = loadEnv(mode, process.cwd(), "");

  if (mode === "production") {
    const required = ["VITE_CONTROL_URL", "VITE_WS_URL"] as const;
    for (const key of required) {
      if (!env[key]?.trim()) {
        throw new Error(
          `${key} is required for production builds. Set it in CI secrets or .env.production.`
        );
      }
    }
  }

  return {
    resolve: previewUI
      ? {
          alias: {
            "@tauri-apps/plugin-http": fileURLToPath(
              new URL("./src/ui-preview.ts", import.meta.url)
            ),
          },
        }
      : undefined,
    define: {
      "import.meta.env.VITE_UI_PREVIEW": JSON.stringify(previewUI),
      ...(previewUI
        ? {
            "import.meta.env.VITE_CONTROL_URL":
              JSON.stringify("https://ui.invalid"),
            "import.meta.env.VITE_WS_URL": JSON.stringify("ws://ui.invalid"),
          }
        : {}),
    },
    plugins: [tailwindcss(), react()],

    build: { rolldownOptions: { input: ["index.html", "overlay.html"] } },
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
      host,
      headers: {
        "Cross-Origin-Resource-Policy": "same-origin",
        "Cross-Origin-Opener-Policy": "same-origin",
      },
      hmr: host
        ? {
            protocol: "ws",
            host,
            port: 1421,
          }
        : undefined,
      watch: {
        ignored: ["**/src-tauri/**"],
      },
    },
  };
});
