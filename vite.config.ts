// Vite configuration for the React client.
// Development: Vite serves the app on port 5173 and forwards /api/gas to the local Apps Script
// stand-in in server/index.ts. Production: the GitHub Action builds with PAGES_BASE=/CGMmap/ so
// asset paths work under https://elhombrej.github.io/CGMmap/, and the app calls Apps Script directly.
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { VERSION_CHANGES, type VersionChanges } from "./src/versionChanges";

// The app version shown in the top bar (src/components/TopBar.tsx) comes from package.json, so a
// release raises "version" there and adds what changed to src/versionChanges.ts.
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

// Reminds whoever builds a release to write its changes for the operators. A warning and not an error, so a forgotten entry
// never stops a deploy.
const versionChangesPlugin: Plugin = {
  name: "version-changes",
  apply: "build",
  buildStart() {
    if (!VERSION_CHANGES.some((entry: VersionChanges) => entry.version === packageVersion)) this.warn(`Version ${packageVersion} has no entry in src/versionChanges.ts`);
  },
};

// The admin site (/admin/) is this same app built with VITE_SITE_KIND=admin. A constant instead of an environment variable,
// so the operators' build leaves the code of src/admin/ out completely.
const isAdminSite: boolean = process.env.VITE_SITE_KIND === "admin";

const apiServerAddress: string = `http://localhost:${process.env.API_PORT || 8787}`;

export default defineConfig({
  base: process.env.PAGES_BASE || "/",
  plugins: [react(), versionFilePlugin, versionChangesPlugin],
  define: { __APP_VERSION__: JSON.stringify(packageVersion), __IS_ADMIN_SITE__: JSON.stringify(isAdminSite) },
  server: {
    port: 5173,
    host: true,
    proxy: { "/api": apiServerAddress },
  },
});
