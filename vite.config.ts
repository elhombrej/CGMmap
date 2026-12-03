// Vite configuration for the React client.
// Development: Vite serves the app on port 5173 and forwards /api/gas to the local Apps Script
// stand-in in server/index.ts. Production: the GitHub Action builds with PAGES_BASE=/CGMmap/ so
// asset paths work under https://elhombrej.github.io/CGMmap/, and the app calls Apps Script directly.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiServerAddress: string = `http://localhost:${process.env.API_PORT || 8787}`;

export default defineConfig({
  base: process.env.PAGES_BASE || "/",
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    proxy: { "/api": apiServerAddress },
  },
});
