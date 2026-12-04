// The map's side of the "CGM Conector" browser extension (extension/ in this repository). Some IMM
// tools live on the intranet, which does not let other sites read it (CORS), so the page cannot fetch
// them itself. The extension can: its content script (extension/content.js) runs in this page, and its
// background worker (extension/background.js) fetches the addresses listed in its manifest.
//
// Used by src/viaPublica/viaPublica.ts today; any future intranet tool can call `connectorFetchText`.
// The drawer (src/components/ViaPublicaDrawer.tsx) uses `isConnectorInstalled` and `CONNECTOR_DOWNLOAD_URL`
// to offer the download when the extension is missing.

const REQUEST_TIMEOUT_MILLISECONDS: number = 35000;

// The packed extension, published next to the site by the GitHub Action (see .github/workflows/deploy-pages.yml).
export const CONNECTOR_DOWNLOAD_URL: string = `${import.meta.env.BASE_URL}cgm-conector.zip`;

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
