import { resolve } from "node:path";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const outDir = process.argv[2];
if (!outDir) {
  throw new Error("A temporary output directory is required");
}
await build({
  root: import.meta.dirname,
  publicDir: false,
  configFile: false,
  envDir: false,
  plugins: [tailwind({ optimize: true }), react()],
  logLevel: "warn",
  build: {
    outDir,
    emptyOutDir: false,
    rolldownOptions: { input: resolve(import.meta.dirname, "index.html") },
  },
});
