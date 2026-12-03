// Where the app gets its data. In production (GitHub Pages) every request goes straight to the
// Apps Script web app, which holds the secrets and the shared review state. In local development
// (`npm run dev`) the same requests go to /api/gas, served by server/index.ts, which behaves like
// Apps Script so the app can be tested without redeploying the script.
//
// Used by useSharedState (state, waze, reviews), parseKml (kml), useBusSession (bus) and TravelTimesDrawer (tt).

// The Apps Script deployment (ends in /exec). Override at build time with VITE_API_URL if it changes.
const APPS_SCRIPT_URL: string =
  "https://script.google.com/macros/s/AKfycbz3m8V-HLQSPZlPvDbll87xmoB1nmq2fZ2zftiQIMjhgAP9EESgJWNEzoapau7qhKQ_/exec";

export const API_BASE_URL: string = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "/api/gas" : APPS_SCRIPT_URL);

// Builds `<base>?src=<source>&key=value…`.
export function buildApiUrl(source: string, parameters: Record<string, string> = {}): string {
  const query: URLSearchParams = new URLSearchParams({ src: source, ...parameters });
  return `${API_BASE_URL}?${query.toString()}`;
}

// Fetches a source as text. Apps Script reports failures as text starting with "ERROR:", so those become errors too.
export async function fetchApiText(source: string, parameters: Record<string, string> = {}): Promise<string> {
  const response: Response = await fetch(buildApiUrl(source, parameters), { cache: "no-store" });
  const text: string = await response.text();
  if (!response.ok) throw new Error(text.slice(0, 160) || `HTTP ${response.status}`);
  if (text.startsWith("ERROR:")) throw new Error(text.slice(6, 200).trim());
  if (text === "unknown source") throw new Error(`el Apps Script no conoce "${source}" (¿falta publicar la versión nueva?)`);
  return text;
}

// Sends a JSON body as text/plain: a "simple" cross-origin request, so the browser skips the CORS
// preflight that Apps Script cannot answer. Apps Script replies through a redirect that fetch follows.
export async function postApiJson<ResponseBody>(body: unknown): Promise<ResponseBody> {
  const response: Response = await fetch(API_BASE_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(body),
  });
  const text: string = await response.text();
  if (!response.ok) throw new Error(text.slice(0, 160) || `HTTP ${response.status}`);
  return JSON.parse(text) as ResponseBody;
}
