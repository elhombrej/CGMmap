// The map's side of the "CGM Conector" browser extension (extension/ in this repository). Some IMM
// tools live on the intranet, which does not let other sites read it (CORS), so the page cannot fetch
// them itself. The extension can: its content script (extension/content.js) runs in this page, and its
// background worker (extension/background.js) fetches the addresses listed in its manifest.
//
// Used by src/viaPublica/viaPublica.ts today; any future intranet tool can call `connectorFetchText`.
// The drawer (src/components/ViaPublicaDrawer.tsx) uses `isConnectorInstalled` and `CONNECTOR_DOWNLOAD_URL`
// to offer the download when the extension is missing.

import extensionManifest from "../../extension/manifest.json";

const REQUEST_TIMEOUT_MILLISECONDS: number = 35000;

// The extension's page in Microsoft Edge Add-ons (hidden listing: only reachable by this link). Installed from
// there, Edge keeps it up to date by itself.
export const CONNECTOR_STORE_URL: string = "https://microsoftedge.microsoft.com/addons/detail/cgm-conector/eanhfmcoicaffbnldiblapaaelmfdked";

// What the extension answers for one request.
interface ConnectorAnswer {
  ok: boolean;
  status?: number;
  text?: string;
  error?: string;
}

interface ConnectorResponseMessage extends ConnectorAnswer {
  source: string;
  type: string;
  requestId: string;
}

// content.js writes its version on the page's root element as soon as the page starts.
export function connectorVersion(): string | null {
  return document.documentElement.dataset.cgmConnector ?? null;
}

export function isConnectorInstalled(): boolean {
  return connectorVersion() !== null;
}

// "store": installed from Edge Add-ons, updates by itself. "manual": loaded by hand from the old zip, never
// updates. "unknown": a copy older than 1.3.0, which did not say (could be either).
export type ConnectorSource = "store" | "manual" | "unknown";

export function connectorSource(): ConnectorSource {
  const source: string | undefined = document.documentElement.dataset.cgmConnectorSource;
  return source === "store" || source === "manual" ? source : "unknown";
}

// The version of the extension in this repository (the one sent to the store).
export const LATEST_CONNECTOR_VERSION: string = extensionManifest.version;

// The oldest copy the map still works with. Below it the map asks for an update. Raise it only when the map starts
// needing something a newer extension adds: the store takes days to approve a version, and until then nobody
// could update, so it must never pass the version published in the store.
export const MINIMUM_CONNECTOR_VERSION: string = "1.2.0";

// "1.1.0" < "1.2.0" compared part by part.
function isOlderVersion(version: string, reference: string): boolean {
  const versionParts: number[] = version.split(".").map(Number);
  const referenceParts: number[] = reference.split(".").map(Number);
  for (let index = 0; index < Math.max(versionParts.length, referenceParts.length); index++) {
    const difference: number = (versionParts[index] ?? 0) - (referenceParts[index] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

// "missing": not installed; "outdated": installed but older than MINIMUM_CONNECTOR_VERSION; "current".
export type ConnectorState = "missing" | "outdated" | "current";

export function connectorState(): ConnectorState {
  const installedVersion: string | null = connectorVersion();
  if (!installedVersion) return "missing";
  return isOlderVersion(installedVersion, MINIMUM_CONNECTOR_VERSION) ? "outdated" : "current";
}

// Fetches an intranet address through the extension and returns the body text.
// Errors carry a readable reason (no permission, no VPN, HTTP status).
export function connectorFetchText(url: string, options: { method?: "GET" | "POST"; body?: string; contentType?: string } = {}): Promise<string> {
  if (!isConnectorInstalled()) return Promise.reject(new Error("falta la extensión CGM Conector"));
  const requestId: string = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise<string>((resolve, reject) => {
    const finish = (): void => {
      window.clearTimeout(timer);
      window.removeEventListener("message", handleMessage);
    };
    // Only answers from this same page, sent by content.js, for this request.
    const handleMessage = (messageEvent: MessageEvent): void => {
      if (messageEvent.source !== window) return;
      const message: ConnectorResponseMessage = messageEvent.data as ConnectorResponseMessage;
      if (message?.source !== "cgm-connector" || message.type !== "connector-response" || message.requestId !== requestId) return;
      finish();
      if (message.ok && typeof message.text === "string") resolve(message.text);
      else reject(new Error(message.error || `la intranet respondió HTTP ${message.status ?? "?"}`));
    };
    const timer: number = window.setTimeout(() => {
      finish();
      reject(new Error("la extensión no respondió"));
    }, REQUEST_TIMEOUT_MILLISECONDS);
    window.addEventListener("message", handleMessage);
    window.postMessage({ source: "cgm-map", type: "connector-fetch", requestId, url, method: options.method ?? "GET", body: options.body, contentType: options.contentType }, window.location.origin);
  });
}
