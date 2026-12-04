// CGM Conector, background worker. Fetches intranet addresses for the Mapa CGM. A web page cannot
// read the intranet (the intranet does not allow other sites, CORS), but an extension can read any
// site listed in its "host_permissions" (manifest.json). content.js hands requests here from the map.
//
// To connect another intranet tool later: add its address to "host_permissions" in manifest.json and
// raise "version". Nothing else here changes; anything not listed there is refused.

const MAXIMUM_RESPONSE_CHARACTERS = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MILLISECONDS = 30000;

/**
 * Turns a match pattern such as "https://intranet.imm.gub.uy/*" into a regular expression.
 * @param {string} pattern
 * @returns {RegExp}
 */
function patternToRegularExpression(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

/**
 * True when the URL is one of the hosts this extension was given.
 * @param {string} url
 * @returns {boolean}
 */
function isAllowedUrl(url) {
  const patterns = chrome.runtime.getManifest().host_permissions || [];
  return patterns.some((pattern) => patternToRegularExpression(pattern).test(url));
}

/**
 * True when the request comes from a Mapa CGM page (the pages content.js runs on).
 * @param {chrome.runtime.MessageSender} sender
 * @returns {boolean}
 */
function isFromMapPage(sender) {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  const contentScripts = chrome.runtime.getManifest().content_scripts || [];
  return contentScripts.some((script) => script.matches.some((pattern) => patternToRegularExpression(pattern).test(sender.url)));
}

/**
 * @typedef {Object} ConnectorRequest
 * @property {string} url
 * @property {string=} method  GET (default) or POST
 * @property {string=} body
 * @property {string=} contentType
 */

/**
 * @typedef {Object} ConnectorAnswer
 * @property {boolean} ok
 * @property {number=} status
 * @property {string=} text
 * @property {string=} error
 */

/**
 * Performs the request and returns the status and body text, or an error message.
 * @param {ConnectorRequest} request
 * @returns {Promise<ConnectorAnswer>}
 */
async function performRequest(request) {
  if (typeof request.url !== "string" || !isAllowedUrl(request.url)) {
    return { ok: false, error: "la extensión no tiene permiso para esa dirección" };
  }
  const method = request.method === "POST" ? "POST" : "GET";
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), REQUEST_TIMEOUT_MILLISECONDS);
  try {
    const response = await fetch(request.url, {
      method,
      cache: "no-store",
      // Sends the intranet's own cookies, if it uses any, like opening the URL in a tab would.
      credentials: "include",
      signal: abortController.signal,
      headers: method === "POST" && request.contentType ? { "Content-Type": request.contentType } : undefined,
      body: method === "POST" ? request.body : undefined,
    });
    const text = await response.text();
    if (text.length > MAXIMUM_RESPONSE_CHARACTERS) return { ok: false, status: response.status, error: "respuesta demasiado grande" };
    return { ok: response.ok, status: response.status, text };
  } catch (error) {
    if (abortController.signal.aborted) return { ok: false, error: "la intranet no respondió en 30 s" };
    return { ok: false, error: `no se pudo conectar con la intranet (¿VPN?): ${String((error && error.message) || error)}` };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "connector-fetch") return false;
  if (!isFromMapPage(sender)) {
    sendResponse({ ok: false, error: "solicitud rechazada" });
    return false;
  }
  performRequest(message).then(sendResponse);
  // Keeps the channel open for the asynchronous answer.
  return true;
});
