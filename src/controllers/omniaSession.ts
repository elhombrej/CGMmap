// Signs in to Omnia by itself, so nobody has to open Omnia before the map can read it. Every reader of Omnia
// (useControllerStatus.ts, src/planCheck/planCheck.ts) asks through `omniaFetchText`: when Omnia answers that this
// browser has no session, it fills in Omnia's sign-in form through the CGM Conector extension and asks again.
//
// The user and the password are never in this code, which is public. The map's server gives them only to somebody
// already signed in to the map (handleOmniaLogin in apps-script/Auth.gs, server/index.ts locally). They are used for one
// request and are not stored or logged.
//
// The session belongs to the browser, as if the operator had typed the password: opening Omnia in a tab finds it
// signed in with the map's account. An open session of any other account is used as it is.

import { postApiJson } from "../api";
import { connectorFetchText } from "../connector/extensionConnector";
import { recordDiagnostic, recordRepeatedDiagnostic } from "../diagnosticLog";

// The page with Omnia's sign-in form.
const OMNIA_SIGN_IN_URL: string = "http://10.210.0.107/Omnia/WebDesktopApp/Frontend/2/Default.aspx";

// Limits, shared by the tabs of this browser. They keep a wrong password from locking the account everybody uses, and
// keep two computers from signing each other out over and over if Omnia allowed a single session per account.
const ATTEMPTS_STORAGE_KEY: string = "cgm-map-omnia-sign-ins";
// Signing out of Omnia is followed by a new sign-in at once, so a few in a row are normal.
const ATTEMPT_WINDOW_MILLISECONDS: number = 10 * 60000;
const MAXIMUM_ATTEMPTS_IN_WINDOW: number = 5;
// How long nothing is tried after Omnia did not accept the account.
const REFUSAL_PAUSE_MILLISECONDS: number = 60 * 60000;

interface SignInHistory {
  // When each sign-in of the last ten minutes was sent.
  attemptTimes: number[];
  // Until when nothing is tried, because Omnia did not accept the last one.
  pausedUntil: number;
}

// Used when the browser blocks storage, so the limits hold at least until the page reloads.
let historyInMemory: SignInHistory = { attemptTimes: [], pausedUntil: 0 };

function readHistory(): SignInHistory {
  try {
    const stored: Partial<SignInHistory> | null = JSON.parse(localStorage.getItem(ATTEMPTS_STORAGE_KEY) ?? "null");
    if (stored && Array.isArray(stored.attemptTimes)) return { attemptTimes: stored.attemptTimes, pausedUntil: Number(stored.pausedUntil) || 0 };
  } catch {
    // Storage blocked or unreadable: the copy in memory is used.
  }
  return historyInMemory;
}

function writeHistory(history: SignInHistory): void {
  historyInMemory = history;
  try {
    localStorage.setItem(ATTEMPTS_STORAGE_KEY, JSON.stringify(history));
  } catch {
    // Storage blocked: the copy in memory is enough for this page.
  }
}

function recentAttemptTimes(history: SignInHistory): number[] {
  return history.attemptTimes.filter((attemptTime: number) => Date.now() - attemptTime < ATTEMPT_WINDOW_MILLISECONDS);
}

function canTryNow(): boolean {
  const history: SignInHistory = readHistory();
  return Date.now() >= history.pausedUntil && recentAttemptTimes(history).length < MAXIMUM_ATTEMPTS_IN_WINDOW;
}

// Opens the sign-in form, fills it in and sends it with everything else the form carries (ASP.NET refuses a form
// without its hidden fields), like the browser does when "Accesar" is clicked.
async function submitSignInForm(): Promise<void> {
  const pageText: string = await connectorFetchText(OMNIA_SIGN_IN_URL);
  const page: Document = new DOMParser().parseFromString(pageText, "text/html");
  const form: HTMLFormElement | null = page.querySelector<HTMLInputElement>("#txtPassword")?.form ?? null;
  const button: HTMLInputElement | null = page.querySelector<HTMLInputElement>("#btnLogin");
  if (!form || !button) throw new Error("Omnia no mostró su formulario de ingreso");

  const account: { userName?: string; password?: string; error?: string } = await postApiJson({ action: "omniaLogin" });
  if (!account.userName || !account.password) throw new Error(account.error || "el servidor no tiene la cuenta de Omnia");

  const fields: URLSearchParams = new URLSearchParams();
  new FormData(form).forEach((value: FormDataEntryValue, name: string) => fields.append(name, String(value)));
  fields.set("txtUsername", account.userName);
  fields.set("txtPassword", account.password);
  fields.set(button.name, button.value);

  // Recorded just before sending: only what reaches Omnia counts towards the limits.
  const history: SignInHistory = readHistory();
  writeHistory({ ...history, attemptTimes: [...recentAttemptTimes(history), Date.now()] });
  // Always the known address, never one read from the page, so the password cannot be sent anywhere else.
  await connectorFetchText(OMNIA_SIGN_IN_URL, { method: "POST", body: fields.toString(), contentType: "application/x-www-form-urlencoded" });
}

// The sign-in under way, shared by the requests that find the session closed at the same time.
let signInUnderWay: Promise<boolean> | null = null;
let lastSignInFinishedAt: number = 0;

// Resolves to true when the form was sent. Whether Omnia accepted it is known by asking for the data again.
function signInToOmnia(): Promise<boolean> {
  if (signInUnderWay) return signInUnderWay;
  if (!canTryNow()) {
    recordRepeatedDiagnostic("omnia", "sin sesión; no se ingresa por el límite de intentos");
    return Promise.resolve(false);
  }
  signInUnderWay = submitSignInForm()
    .then(
      () => {
        recordDiagnostic("omnia: formulario de ingreso enviado");
        return true;
      },
      (error: unknown) => {
        recordDiagnostic(`omnia: no se pudo ingresar: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      },
    )
    .finally(() => {
      lastSignInFinishedAt = Date.now();
      signInUnderWay = null;
    });
  return signInUnderWay;
}

// Without a session Omnia answers 401 or 403, or sends its sign-in page instead of JSON.
function isSignedOutError(error: unknown): boolean {
  return /HTTP 40[13]\b/.test(error instanceof Error ? error.message : String(error));
}

function isJsonText(text: string): boolean {
  return /^\s*[{[]/.test(text);
}

// `connectorFetchText` for Omnia's data addresses, signing in first when it is needed. When the sign-in is not possible
// it answers, or fails, exactly as Omnia did, so each caller keeps showing its own "Iniciá sesión en Omnia" message.
// `hasData` tells an answer with data from one without a session, for addresses where being JSON is not enough.
export async function omniaFetchText(url: string, options: Parameters<typeof connectorFetchText>[1] = {}, hasData: (text: string) => boolean = isJsonText): Promise<string> {
  const askedAt: number = Date.now();
  let answer: string = "";
  let failure: unknown = null;
  try {
    answer = await connectorFetchText(url, options);
    if (hasData(answer)) return answer;
  } catch (error) {
    if (!isSignedOutError(error)) throw error;
    failure = error;
  }

  // Another request may have signed in while this one was waiting; then it only has to ask again.
  const hasSignedInMeanwhile: boolean = signInUnderWay === null && lastSignInFinishedAt >= askedAt;
  if (!hasSignedInMeanwhile && !(await signInToOmnia())) {
    if (failure) throw failure;
    return answer;
  }

  try {
    const secondAnswer: string = await connectorFetchText(url, options);
    if (hasData(secondAnswer)) recordDiagnostic("omnia: sesión abierta, los datos llegaron");
    else pauseAfterRefusal();
    return secondAnswer;
  } catch (error) {
    if (isSignedOutError(error)) pauseAfterRefusal();
    throw error;
  }
}

// Omnia did not open a session with the account: stop for an hour, the operator can still sign in by hand.
function pauseAfterRefusal(): void {
  recordDiagnostic("omnia: sigue sin sesión después de ingresar; se pausa una hora");
  writeHistory({ ...readHistory(), pausedUntil: Date.now() + REFUSAL_PAUSE_MILLISECONDS });
}
