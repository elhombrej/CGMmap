// Entry point loaded by index.html: mounts the App and the ADG theme stylesheet.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { LoginGate } from "./components/LoginGate";
import { startRecordingPageErrors } from "./diagnosticLog";
import "./styles/theme.css";
// Temporary festive skin, only active while <html data-festive="on"> (the "Modo navidad" switch).
import "./styles/navidad.css";

// The dev site (VITE_SITE_LABEL, see .github/workflows/deploy-pages.yml) marks its browser tab too, and keeps a log.
if (import.meta.env.VITE_SITE_LABEL) document.title = `[${import.meta.env.VITE_SITE_LABEL}] ${document.title}`;
if (__IS_ADMIN_SITE__) document.title = `Admin · ${document.title}`;
startRecordingPageErrors();

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <LoginGate>
      <App />
    </LoginGate>
  </StrictMode>,
);
