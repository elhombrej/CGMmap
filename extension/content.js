// CGM Conector, page side. Runs inside the Mapa CGM page (GitHub Pages or the local dev server, see
// "content_scripts" in manifest.json). It marks the page so the map knows the extension is installed,
// and passes the map's requests to background.js, which is allowed to read the intranet. The map's
// half of this conversation is src/connector/extensionConnector.ts.
//
// Messages use window.postMessage inside this one page: the map sends { source: "cgm-map" },
// this script answers with { source: "cgm-connector" }. Only messages from this same window are read.

const CONNECTOR_VERSION = chrome.runtime.getManifest().version;

// The map reads this attribute on load to show "conectado" instead of the install hint.
document.documentElement.dataset.cgmConnector = CONNECTOR_VERSION;
// Where this copy came from: the store adds "update_url" to the manifest of what it installs (and then updates
// it by itself); a copy loaded by hand in developer mode has none. Versions before 1.3.0 did not say.
document.documentElement.dataset.cgmConnectorSource = "update_url" in chrome.runtime.getManifest() ? "store" : "manual";

/**
 * Relays one request from the map to the background worker and posts the answer back to the page.
 * @param {MessageEvent} messageEvent
 */
function handlePageMessage(messageEvent) {
  if (messageEvent.source !== window) return;
  const request = messageEvent.data;
  if (!request || request.source !== "cgm-map" || request.type !== "connector-fetch") return;
  const reply = (body) => window.postMessage({ source: "cgm-connector", type: "connector-response", requestId: request.requestId, ...body }, window.location.origin);
  chrome.runtime
    .sendMessage({ type: "connector-fetch", url: request.url, method: request.method, body: request.body, contentType: request.contentType })
    .then((answer) => reply(answer || { ok: false, error: "sin respuesta de la extensión" }))
    .catch((error) => reply({ ok: false, error: String((error && error.message) || error) }));
}

window.addEventListener("message", handlePageMessage);

// Announce in case the map loaded first and is already waiting.
window.postMessage({ source: "cgm-connector", type: "connector-ready", version: CONNECTOR_VERSION }, window.location.origin);
