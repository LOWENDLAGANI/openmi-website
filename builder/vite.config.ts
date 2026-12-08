import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const versionJson = JSON.parse(
  readFileSync(resolve(__dirname, "../version.json"), "utf8"),
) as { version?: string };
const appVersion = String(versionJson.version || "1.0.0").trim().replace(/^v/i, "");

export default defineConfig({
  plugins: [react()],
  base: "/build/",
  define: {
    __OPENMI_VERSION__: JSON.stringify(`v${appVersion}`),
  },
  build: {
    outDir: "../build",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
  },
});
