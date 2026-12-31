// Sign-in for the whole web app. Nothing is served without a valid token, so the user and password are checked
// here, on the server, and never shipped inside the page.
//
// Script Properties (Project Settings > Script Properties), like every other secret of this project:
//   AUTH_USER      - the user name operators type (the Omnia one)
//   AUTH_PASSWORD  - its password
//   AUTH_SECRET    - a long random string that signs the tokens (e.g. 64 random characters). Changing it signs everybody out.
// If any of the three is missing, nobody can sign in (the app fails closed).
//
// Flow: the page POSTs {"action":"login","userName":"…","password":"…"} and receives {"token":"…"}. The token is
// "<payload>.<signature>": the payload holds the expiry time and the signature is an HMAC-SHA256 of it made with
// AUTH_SECRET, so it cannot be forged or extended. Every other request carries it as `token` (a query parameter
// for GET, a JSON field for POST), and doGet / doPost reject the request when it is missing, wrong or expired.

const AUTH_TOKEN_LIFETIME_MS = 12 * 60 * 60 * 1000;
const AUTH_ERROR_TEXT = "no autorizado";
// Failed sign-ins are counted for everybody together (Apps Script does not tell us the caller's address).
const AUTH_MAXIMUM_FAILURES = 30;
const AUTH_FAILURE_WINDOW_SECONDS = 600;
const AUTH_FAILURE_CACHE_KEY = "auth-failures";

// Compares two strings in time that depends only on their length, so the answer cannot be guessed character by character.
function safeEquals(first, second) {
  const firstText = String(first), secondText = String(second);
  let difference = firstText.length === secondText.length ? 0 : 1;
  for (let index = 0; index < Math.max(firstText.length, secondText.length); index++) {
    difference |= (firstText.charCodeAt(index) || 0) ^ (secondText.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function signTokenPayload(payloadPart, secret) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payloadPart, secret));
}

// True when `token` was issued by handleLogin, is not expired and was signed with the current AUTH_SECRET.
function isTokenValid(token) {
  const secret = PropertiesService.getScriptProperties().getProperty("AUTH_SECRET");
  const parts = String(token || "").split(".");
  if (!secret || parts.length !== 2) return false;
  if (!safeEquals(parts[1], signTokenPayload(parts[0], secret))) return false;
  try {
    const payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
    return Number(payload.expiresAt) > Date.now();
  } catch (error) {
    return false;
  }
}

// POST {"action":"login", userName, password}: answers {"token": …} or {"error": …}.
function handleLogin(request) {
  const properties = PropertiesService.getScriptProperties();
  const expectedUser = properties.getProperty("AUTH_USER");
  const expectedPassword = properties.getProperty("AUTH_PASSWORD");
  if (!expectedUser || !expectedPassword || !properties.getProperty("AUTH_SECRET")) {
    return { error: "El ingreso todavía no está configurado en el servidor." };
  }
  const cache = CacheService.getScriptCache();
  if (Number(cache.get(AUTH_FAILURE_CACHE_KEY) || 0) >= AUTH_MAXIMUM_FAILURES) {
    return { error: "Demasiados intentos fallidos. Esperá unos minutos." };
  }
  // Both are always compared, so a wrong user name takes as long as a wrong password.
  const isUserCorrect = safeEquals(String(request.userName || "").trim(), expectedUser);
  const isPasswordCorrect = safeEquals(String(request.password || ""), expectedPassword);
  if (!(isUserCorrect && isPasswordCorrect)) {
    cache.put(AUTH_FAILURE_CACHE_KEY, String(Number(cache.get(AUTH_FAILURE_CACHE_KEY) || 0) + 1), AUTH_FAILURE_WINDOW_SECONDS);
    Utilities.sleep(700);   // slows down guessing
    return { error: "Usuario o contraseña incorrectos." };
  }
  const expiresAt = Date.now() + AUTH_TOKEN_LIFETIME_MS;
  const payloadPart = Utilities.base64EncodeWebSafe(Utilities.newBlob(JSON.stringify({ expiresAt: expiresAt })).getBytes());
  const token = payloadPart + "." + signTokenPayload(payloadPart, properties.getProperty("AUTH_SECRET"));
  return { token: token, expiresAt: expiresAt };
}

// One-time setup, because the Script Properties screen is read-only once the project has more than 50 properties
// (the shared events live there). To use it:
//   1. In the Apps Script editor (not in this repository), type the real user and password below.
//   2. Pick `setupAuth` in the function list and press Run (accept the permissions prompt the first time).
//   3. Put the placeholders back or delete what you typed, and never commit it. The values now live in Script Properties.
// AUTH_SECRET is generated here, so there is nothing to invent. Running it again with the same user and password keeps the
// secret (people stay signed in); pass true to the last line's rotate flag below to sign everybody out.
function setupAuth() {
  const userName = "PUT_USER_HERE";
  const password = "PUT_PASSWORD_HERE";
  const rotateSecret = false;
  if (userName === "PUT_USER_HERE" || password === "PUT_PASSWORD_HERE") {
    throw new Error("Escribí el usuario y la contraseña reales en setupAuth antes de ejecutarla (y no los subas al repositorio).");
  }
  const properties = PropertiesService.getScriptProperties();
  properties.setProperty("AUTH_USER", userName);
  properties.setProperty("AUTH_PASSWORD", password);
  if (rotateSecret || !properties.getProperty("AUTH_SECRET")) {
    properties.setProperty("AUTH_SECRET", Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid());
  }
  Logger.log("Ingreso configurado para el usuario " + userName + ".");
}

// Shows which of the three properties exist (never their values), to check the setup without the properties screen.
function checkAuthSetup() {
  const properties = PropertiesService.getScriptProperties();
  Logger.log(["AUTH_USER", "AUTH_PASSWORD", "AUTH_SECRET"].map(function (name) { return name + ": " + (properties.getProperty(name) ? "OK" : "FALTA"); }).join("\n"));
}

// ---- The account the map signs in to Omnia with ---------------------------------------------------------------
// POST {"action":"omniaLogin"} with a valid token: answers {"userName", "password"} so the page can fill in Omnia's
// sign-in form on the operator's own network (src/controllers/omniaSession.ts); this script cannot reach Omnia.
// It is the account of the map itself, which whoever holds a token has already typed, unless OMNIA_USER and
// OMNIA_PASSWORD name another one. Anybody signed in to the map can read what this answers, so never put an
// administrator's account there.
function handleOmniaLogin() {
  const properties = PropertiesService.getScriptProperties();
  const omniaUser = properties.getProperty("OMNIA_USER");
  const omniaPassword = properties.getProperty("OMNIA_PASSWORD");
  if (omniaUser && omniaPassword) return { userName: omniaUser, password: omniaPassword };
  return { userName: properties.getProperty("AUTH_USER"), password: properties.getProperty("AUTH_PASSWORD") };
}

// Only needed when Omnia's account is not the map's. Used like setupAuth above: type the real values in the Apps
// Script editor, run it once and put the placeholders back. Never commit them.
function setupOmniaAccount() {
  const userName = "PUT_USER_HERE";
  const password = "PUT_PASSWORD_HERE";
  if (userName === "PUT_USER_HERE" || password === "PUT_PASSWORD_HERE") {
    throw new Error("Escribí el usuario y la contraseña de Omnia en setupOmniaAccount antes de ejecutarla (y no los subas al repositorio).");
  }
  PropertiesService.getScriptProperties().setProperties({ OMNIA_USER: userName, OMNIA_PASSWORD: password });
  Logger.log("Cuenta de Omnia configurada.");
}
