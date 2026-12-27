// Waze, My Maps and Montevideo live buses: downloaded at most one at a time and cached (see Cache.gs).
// doGet in Router.gs serves them; SharedEvents.gs reads the Waze feed through readFeed.

const CHUNK_SIZE = 90000;   // CacheService limits a value to 100 KB, so long feeds are split.
const CACHE_SECONDS = { waze: 55, kml: 55, bus: 8, ute: 55 };   // shorter than the 10 s page polling, so every poll sees fresh data
const DEFAULT_MVD_TOKEN_URL = "https://mvdapi-auth.montevideo.gub.uy/token";
const DEFAULT_BUS_API_URL = "https://api.montevideo.gub.uy/api/transportepublico/buses";

// ---- One download at a time ------------------------------------------------
// The Waze feed sometimes hangs for a minute or more, and UrlFetchApp has no timeout. Without care every
// poll that finds the cache expired starts its own download, the hung downloads pile up, and Apps Script's
// limit on simultaneous runs then delays everything else (My Maps, reviews). So:
//   - only one request downloads a feed at a time (a short "<source>_fetching" marker in the cache);
//   - every other request gets the last good copy ("<source>_last", kept longer) right away;
//   - if a download fails and a last good copy exists, that copy is served instead of an error.
// `allowStale` false (the shared-events refresh) returns null instead of an old copy, so events are only
// ever compared against a fresh feed. `skipFreshCopy` (the map's camera load on every page open, ?src=kml&refresh=1)
// always downloads, so a change made in My Maps shows on the next reload. It never answers with an older copy, not even
// when another download is under way or this one fails: the page has its own copy and says that it is not up to date.
const STALE_COPY_SECONDS = { waze: 1800, kml: 21600, bus: 60, ute: 600 };
const FETCH_MARKER_SECONDS = 120;

function readFeed(sourceName, allowStale, skipFreshCopy) {
  if (skipFreshCopy) return keepFeed(sourceName, fetchPlainFeed(sourceName));
  const fresh = readCache(sourceName);
  if (fresh !== null) return fresh;
  const cache = CacheService.getScriptCache();
  const markerKey = sourceName + "_fetching";
  const lastGood = allowStale ? readCache(sourceName + "_last") : null;
  if (cache.get(markerKey)) {
    if (!allowStale) return null;               // someone else is downloading: skip this refresh
    if (lastGood !== null) return lastGood;     // serve the previous copy instead of waiting
  }
  cache.put(markerKey, "1", FETCH_MARKER_SECONDS);
  let body;
  try {
    body = sourceName === "bus" ? fetchBuses() : fetchPlainFeed(sourceName);
  } catch (error) {
    if (lastGood !== null) return lastGood;
    throw error;
  } finally {
    cache.remove(markerKey);
  }
  return keepFeed(sourceName, body);
}

// Saves a download for the requests that come after it, and hands it back.
function keepFeed(sourceName, body) {
  writeCache(sourceName, body, CACHE_SECONDS[sourceName]);
  writeCache(sourceName + "_last", body, STALE_COPY_SECONDS[sourceName]);
  return body;
}

// ---- Waze and My Maps ------------------------------------------------------
// UTE's live outage numbers per urban zone (public, no key). The page cannot read it directly: UTE's service
// does not allow other sites, so it comes through here like the other feeds (src/ute/useUteOutages.ts).
const UTE_URBAN_AFFECTATIONS_URL = "https://apps2.ute.com.uy/SioServEcse/api/Ecse/ObtenerAfectacionesUrbanas";

function fetchPlainFeed(sourceName) {
  if (sourceName === "ute") {
    const uteAnswer = UrlFetchApp.fetch(UTE_URBAN_AFFECTATIONS_URL, { muteHttpExceptions: true, followRedirects: true });
    if (uteAnswer.getResponseCode() !== 200) throw new Error("UTE HTTP " + uteAnswer.getResponseCode());
    return uteAnswer.getContentText();
  }
  const targetUrl = PropertiesService.getScriptProperties().getProperty(sourceName === "waze" ? "WAZE_URL" : "KML_URL");
  if (!targetUrl) throw new Error("script property not set for " + sourceName);
  // My Maps: a changing extra parameter so no cache between here and Google returns an older export.
  const requestUrl = sourceName === "kml" ? targetUrl + (targetUrl.indexOf("?") >= 0 ? "&" : "?") + "nocache=" + Date.now() : targetUrl;
  const upstream = UrlFetchApp.fetch(requestUrl, { muteHttpExceptions: true, followRedirects: true });
  if (upstream.getResponseCode() !== 200) throw new Error("upstream HTTP " + upstream.getResponseCode());
  return upstream.getContentText();
}

// ---- Montevideo live buses (OAuth2 client credentials) ----------------------
function getMontevideoToken(forceRefresh) {
  const cache = CacheService.getScriptCache();
  if (!forceRefresh) { const cached = cache.get("mvd_token"); if (cached) return cached; }
  const properties = PropertiesService.getScriptProperties();
  const clientId = properties.getProperty("MVD_CLIENT_ID"), clientSecret = properties.getProperty("MVD_CLIENT_SECRET");
  if (!clientId || !clientSecret) throw new Error("MVD_CLIENT_ID / MVD_CLIENT_SECRET not set");
  const tokenUrl = properties.getProperty("MVD_TOKEN_URL") || DEFAULT_MVD_TOKEN_URL;

  // First try HTTP Basic credentials; if rejected, try credentials in the form body.
  let response = UrlFetchApp.fetch(tokenUrl, { method: "post", muteHttpExceptions: true,
    headers: { Authorization: "Basic " + Utilities.base64Encode(clientId + ":" + clientSecret) },
    payload: { grant_type: "client_credentials" } });
  if (response.getResponseCode() !== 200) {
    response = UrlFetchApp.fetch(tokenUrl, { method: "post", muteHttpExceptions: true,
      payload: { grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret } });
  }
  if (response.getResponseCode() !== 200) throw new Error("token HTTP " + response.getResponseCode() + " " + response.getContentText().slice(0, 120));
  const token = JSON.parse(response.getContentText());
  if (!token.access_token) throw new Error("token response without access_token");
  const lifetime = Math.max(60, Math.min(21000, (Number(token.expires_in) || 3600) - 120));
  cache.put("mvd_token", token.access_token, lifetime);
  return token.access_token;
}

function fetchBuses() {
  const busUrl = PropertiesService.getScriptProperties().getProperty("BUS_API_URL") || DEFAULT_BUS_API_URL;
  const request = (token) => UrlFetchApp.fetch(busUrl, { muteHttpExceptions: true, headers: { Authorization: "Bearer " + token, Accept: "application/json" } });
  let response = request(getMontevideoToken(false));
  if (response.getResponseCode() === 401) response = request(getMontevideoToken(true));   // token expired early
  if (response.getResponseCode() !== 200) throw new Error("buses HTTP " + response.getResponseCode() + " " + response.getContentText().slice(0, 120));
  return response.getContentText();
}
