// Vite configuration for the React client.
// Development: Vite serves the app on port 5173 and forwards /api/gas to the local Apps Script
// stand-in in server/index.ts. Production: the GitHub Action builds with PAGES_BASE=/CGMmap/ so
// asset paths work under https://elhombrej.github.io/CGMmap/, and the app calls Apps Script directly.
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// The app version shown in the top bar (src/components/TopBar.tsx) comes from package.json, so raising
// "version" there before a release is the only step needed.
const packageVersion: string = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

// Writes dist/version.json next to index.html. Open tabs read it (src/hooks/useAppUpdate.ts) to notice that a
// newer version was published and offer to load it.
const versionFilePlugin: Plugin = {
  name: "version-file",
  apply: "build",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ version: packageVersion }) });
  },
};

const apiServerAddress: string = `http://localhost:${process.env.API_PORT || 8787}`;

export default defineConfig({
  base: process.env.PAGES_BASE || "/",
  plugins: [react(), versionFilePlugin],
  define: { __APP_VERSION__: JSON.stringify(packageVersion) },
  server: {
    port: 5173,
    host: true,
    proxy: { "/api": apiServerAddress },
  },
});
