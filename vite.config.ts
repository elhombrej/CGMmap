// Vite configuration for the React client. In development Vite serves the app on port 5173
// and forwards the API (/api) and the live WebSocket (/ws) to the Node server in server/index.ts.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiServerAddress: string = `http://localhost:${process.env.API_PORT || 8787}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    proxy: {
      "/api": apiServerAddress,
      "/ws": { target: apiServerAddress, ws: true },
    },
  },
});
