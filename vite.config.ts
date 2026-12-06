// Vite configuration for the React client.
// Development: Vite serves the app on port 5173 and forwards /api/gas to the local Apps Script
// stand-in in server/index.ts. Production: the GitHub Action builds with PAGES_BASE=/CGMmap/ so
// asset paths work under https://elhombrej.github.io/CGMmap/, and the app calls Apps Script directly.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// The app version shown in the top bar (src/components/TopBar.tsx) comes from package.json, so raising
// "version" there before a release is the only step needed.
const packageVersion: string = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

const apiServerAddress: string = `http://localhost:${process.env.API_PORT || 8787}`;

export default defineConfig({
  base: process.env.PAGES_BASE || "/",
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(packageVersion) },
  server: {
    port: 5173,
    host: true,
    proxy: { "/api": apiServerAddress },
  },
});
