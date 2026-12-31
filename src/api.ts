// Where the app gets its data. In production (GitHub Pages) every request goes straight to the
// Apps Script web app, which holds the secrets and the shared review state. In local development
// (`npm run dev`) the same requests go to /api/gas, served by server/index.ts, which behaves like
// Apps Script so the app can be tested without redeploying the script.
//
// Used by useSharedState (state, waze, reviews), parseKml (kml), useBusSession (bus) and TravelTimesDrawer (tt).

// The Apps Script deployment (ends in /exec). Override at build time with VITE_API_URL if it changes.
const APPS_SCRIPT_URL: string =
  "https://script.google.com/macros/s/AKfycbw2bB8nBhtsdeQRYa7_dbTpZdk-dnPzfIuj7wdcZtxI-Lo47EhSULWqAHKtKaGmWHD5/exec";

export const API_BASE_URL: string = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "/api/gas" : APPS_SCRIPT_URL);

// Sign-in. The user and password are checked by the server (apps-script/Auth.gs, server/index.ts locally), which
// answers a signed token. The token lives in sessionStorage (so a reload keeps the session, a closed tab ends it)
// and travels with every request below. When the server stops accepting it (expired after 12 hours, or the
// server's secret changed), it is dropped and AUTH_EXPIRED_EVENT tells LoginGate to ask again.
// The admin site has its own token: both sites share the browser's storage, and an operator's one has no admin role.
const AUTH_TOKEN_STORAGE_KEY: string = __IS_ADMIN_SITE__ ? "cgm-map-admin-auth-token" : "cgm-map-auth-token";
export const AUTH_EXPIRED_EVENT: string = "cgm-map-auth-expired";
// The server's refusal text, as written in apps-script/Auth.gs.
const AUTH_ERROR_TEXT: string = "no autorizado";

export function readAuthToken(): string {
  try {
    return sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function writeAuthToken(token: string): void {
  try {
    if (token) sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    else sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    // Storage blocked: the token is not kept, so the next reload asks for the password again.
  }
}

export function signOut(): void {
  writeAuthToken("");
}

// Called when the server refuses a request for lack of a valid token.
function handleAuthRefused(): never {
  writeAuthToken("");
  window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  throw new Error("la sesión venció; volvé a ingresar");
}

// Asks the server to check the user and password. Resolves when the token was stored; rejects with a message
// written for the operator ("Usuario o contraseña incorrectos.") otherwise.
export async function signIn(userName: string, password: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(API_BASE_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "login", userName, password, ...(__IS_ADMIN_SITE__ ? { site: "admin" } : {}) }),
    });
  } catch {
    throw new Error("No se pudo conectar con el servidor.");
  }
  let answer: { token?: string; error?: string };
  try {
    answer = JSON.parse(await response.text()) as { token?: string; error?: string };
  } catch {
    throw new Error("El servidor no respondió como se esperaba.");
  }
  if (!answer.token) throw new Error(answer.error || "No se pudo ingresar.");
  writeAuthToken(answer.token);
}

// Builds `<base>?src=<source>&key=value…&token=…`.
export function buildApiUrl(source: string, parameters: Record<string, string> = {}): string {
  const query: URLSearchParams = new URLSearchParams({ src: source, ...parameters, token: readAuthToken() });
  return `${API_BASE_URL}?${query.toString()}`;
}

// Fetches a source as text. Apps Script reports failures as text starting with "ERROR:", so those become errors too.
// `timeoutMilliseconds` (used by the regular polls in useSharedState) gives up on a request that hangs, so a
// stuck Apps Script run cannot leave the page waiting forever; slow one-off loads such as travel times omit it.
export async function fetchApiText(source: string, parameters: Record<string, string> = {}, timeoutMilliseconds?: number): Promise<string> {
  const abortController: AbortController = new AbortController();
  const timer: number | undefined = timeoutMilliseconds ? window.setTimeout(() => abortController.abort(), timeoutMilliseconds) : undefined;
  let response: Response;
  try {
    response = await fetch(buildApiUrl(source, parameters), { cache: "no-store", signal: abortController.signal });
  } catch (error) {
    if (abortController.signal.aborted) throw new Error(`el servidor no respondió en ${Math.round((timeoutMilliseconds ?? 0) / 1000)} s`);
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
  const text: string = await response.text();
  if (!response.ok) throw new Error(text.slice(0, 160) || `HTTP ${response.status}`);
  if (text.startsWith("ERROR:") && text.slice(6, 80).trim() === AUTH_ERROR_TEXT) handleAuthRefused();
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
    body: JSON.stringify({ ...(body as object), token: readAuthToken() }),
  });
  const text: string = await response.text();
  if (!response.ok) throw new Error(text.slice(0, 160) || `HTTP ${response.status}`);
  const parsed: unknown = JSON.parse(text);
  if ((parsed as { error?: string } | null)?.error === AUTH_ERROR_TEXT) handleAuthRefused();
  return parsed as ResponseBody;
}

// Turns a technical load error ("HTTP 502", "Failed to fetch", "el Apps Script no conoce …") into a short phrase an
// operator can read. Messages that are already written for operators (the CGM Conector or an Omnia session) pass
// through unchanged. The technical text still goes to the browser console, and the sidebar shows it on hover.
export function friendlyLoadError(rawMessage: string): string {
  if (/extensión|sesión/i.test(rawMessage)) return rawMessage;   // includes "la sesión venció"
  console.warn("[Mapa CGM] error de carga:", rawMessage);
  if (/no respondió en|timeout|abort/i.test(rawMessage)) return "el servicio tardó demasiado en responder; se reintenta solo";
  if (/no conoce|unknown source|falta publicar/i.test(rawMessage)) return "todavía no está disponible";
  if (/failed to fetch|networkerror|load failed|network/i.test(rawMessage)) return "sin conexión; se reintenta solo";
  return "no se pudo actualizar; se reintenta solo";
}
