// Entry points of the web app: doGet routes each ?src= request to its feature file, doPost (in
// SharedEvents.gs) takes the review and "opened" clicks. The files of this project share one global scope:
//   Router.gs        - doGet and the two output helpers
//   Auth.gs          - sign-in: login check and signed tokens; every request needs a valid `token`
//   Admin.gs         - the actions of the admin site, refused to everybody else
//   OttoAccounts.gs  - lends each computer a shared OTTO account that no other one is using
//   Feeds.gs         - Waze, My Maps and live buses, one download at a time
//   Cache.gs         - chunked CacheService helpers used by every feature
//   TravelTimes.gs   - Acyclica travel times, diagnostics and the 5-minute shift timer
//   TravelTimesHistory.gs - the history of the travel times an operator loaded from the workbook, shared by everyone
//   SharedEvents.gs  - shared accidents / stopped vehicles with reviews (doPost lives here)
//   ControllerMarks.gs - On / Off / opened marks of the Omnia controllers, kept until someone changes them or the failure ends
//   DayReport.gs     - the day's incidents, controllers and shared edits of the "Reporte de tránsito" document
//   AutoSend.gs      - the switch of the automatic mode of the road signs, only for the admin site
//   NameVote.gs      - the vote for the application's name
//   Recordings.gs    - passes the recordings of incidents from one computer to another; keeps none of them
//   DiagnosticLog.gs - the dev site's log, kept 6 hours
//   ServiceNumbers.gs - Antel / UTE service numbers per controller, read from a private sheet
//   TrafficLights.gs - traffic-light reports from the public intake sheet (the browser places them on the map)
//
// Google Apps Script web app: free backend for the map.
// Secrets live in Script Properties (Project Settings > Script Properties), never in code:
//   WAZE_URL, KML_URL                      - the two feed URLs
//   MVD_CLIENT_ID, MVD_CLIENT_SECRET       - Intendencia de Montevideo API credentials (live buses)
//   MVD_TOKEN_URL, BUS_API_URL             - optional overrides of the two Montevideo endpoints
//   AUTH_USER, AUTH_PASSWORD, AUTH_SECRET  - the sign-in of the page and the key that signs its tokens (Auth.gs)
//   ADMIN_USER, ADMIN_PASSWORD             - the account of the admin site (Auth.gs)
//   OMNIA_USER, OMNIA_PASSWORD             - optional account the map signs in to Omnia with; default: the two above (Auth.gs)
//   OTTO_ACCOUNTS                          - the shared OTTO accounts (OttoAccounts.gs)
//   ACYCLICA_API_KEY                       - Acyclica API token (travel times); ACYCLICA_BASE optional (default https://go.acyclica.com)
//   ACYCLICA_ROUTE_IDS                     - optional JSON {"4.1a": 1234, ...} pinning a sign code to an Acyclica route id
// Every request below also carries &token=… (POST: a "token" field), obtained with POST {"action":"login","userName","password"}.
// Usage from the page: <web app url>?src=waze | kml | bus | tt&day=YYYY-MM-DD[&refresh=1]
//                     (kml&refresh=1 downloads My Maps again instead of using the cached copy)
//                     <web app url>?src=sensors    Acyclica sensors in Montevideo (last report of each)
//                     <web app url>?src=ttreport[&until=HH:MM]   Reporte de comunicacion (6 routes, last 10 minutes, or the 10 before that time today)
//                     <web app url>?src=tthistory  the saved history of the travel times, or null
//                     <web app url>?src=dayreport  what the "Reporte de tránsito" document is made of
//                     <web app url>?src=namevote   the vote for the application's name
//                     <web app url>?src=semaforos  traffic-light reports of the last 7 days
//                     <web app url>?src=ttroutes[&q=words]  |  ttprobe&day=YYYY-MM-DD&ids=1,2[&kind=segment]   Acyclica route diagnostics
//                     <web app url>?src=servicenumbers  Antel / UTE service numbers of each controller (private sheet)
//                     <web app url>?src=ute        UTE power outages per urban zone (Feeds.gs)
//                     <web app url>?src=state&user=Name   shared accidents / stopped vehicles with reviews (24 h)
//                     <web app url>?src=storage   Script Properties usage (sizes only, limit 500 KB)
//                     POST <web app url> {"action":"review","eventIdentifier":"…","status":"confirmed"|"not_found"|null,"userName":"…"}
//                     POST <web app url> {"action":"view","eventIdentifier":"…","userName":"…"}   someone opened the event
//                     POST <web app url> {"action":"controllerMark","controllerIdentifier":"…","state":"on"|"off"|"viewed"|null,"status":"…","userName":"…"}
//                     POST <web app url> {"action":"controllerMarkReset","marks":[{"controllerIdentifier":"…","markedAt":0}]}
//                     POST <web app url> {"action":"dayReportControllers"|"dayReportEdit",…}   see DayReport.gs
//                     POST <web app url> {"action":"adminRemoveName","optionIdentifier":"…"}   admin site only, see Admin.gs
//                     POST <web app url> {"action":"adminAutoSend"} | {"action":"adminSetAutoSend","isOn":true|false}   admin site only, see AutoSend.gs
//                     POST <web app url> {"action":"nameVote"|"nameVoteOption",…}   see NameVote.gs
//                     POST <web app url> {"action":"recordingSync"|"recordingClaim"|"recordingAsk"|"recordingUpload"|"recordingDownload",…}   see Recordings.gs
//                     POST <web app url> {"action":"travelTimeHistory","history":{…},"userName":"…"}   see TravelTimesHistory.gs
//                     POST <web app url> {"action":"omniaLogin"}   the account the map signs in to Omnia with
//                     POST <web app url> {"action":"ottoAccount","holder":"…",…}   a shared OTTO account   see OttoAccounts.gs
//                     POST <web app url> {"action":"diagnosticLog","entries":["…"]}   the dev site's log
//                     POST <web app url> {"action":"readDiagnosticLog","readKey":"…"}   reads it (own key, no token)
// Each feed is cached for a few seconds so any number of viewers causes few upstream calls.

function doGet(event) {
  if (!isTokenValid(event.parameter.token)) return textOutput("ERROR: " + AUTH_ERROR_TEXT);   // see Auth.gs
  const sourceName = event.parameter.src;
  if (sourceName === "tt") {   // travel-time table: own cache rules, own parameters
    try { return textOutput(handleTravelTimes(event)); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "ttreport") {   // Reporte de comunicacion: last 10 minutes, 1-minute values
    try { return textOutput(handleCommunicationReport(event)); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "tthistory") {   // history behind the published minutes (TravelTimesHistory.gs)
    try { return textOutput(handleTravelTimesHistory()); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "sensors") {   // Acyclica sensors in Montevideo with their last report time
    try { return textOutput(handleSensors()); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "semaforos") {   // traffic-light reports from the public intake sheet
    try { return textOutput(handleTrafficLights()); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "servicenumbers") {   // Antel / UTE service numbers of the controllers (ServiceNumbers.gs)
    try { return textOutput(handleServiceNumbers()); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "ttroutes" || sourceName === "ttprobe") {   // read-only diagnostics for choosing Acyclica routes
    try { return textOutput(JSON.stringify(sourceName === "ttroutes" ? listAcyclicaRoutes(event) : probeAcyclicaRoutes(event))); }
    catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "state") {   // shared review state for the React map (see "Shared events" below)
    try { return jsonOutput(handleSharedState(event)); } catch (error) { return jsonOutput({ error: error.message }); }
  }
  if (sourceName === "dayreport") {   // what the "Reporte de tránsito" document is made of (DayReport.gs)
    try { return textOutput(JSON.stringify(handleDayReport())); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "namevote") {   // the vote for the application's name (NameVote.gs)
    try { return textOutput(JSON.stringify(handleNameVote())); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "storage") {   // how full Script Properties are (sizes only)
    try { return jsonOutput(handleStorageReport()); } catch (error) { return jsonOutput({ error: error.message }); }
  }
  if (!CACHE_SECONDS[sourceName]) return textOutput("unknown source");
  try {
    // Only the camera list may skip the cache: it is asked once per page open, the other feeds every few seconds.
    return textOutput(readFeed(sourceName, true, sourceName === "kml" && event.parameter.refresh === "1"));
  } catch (error) {
    return textOutput("ERROR: " + error.message);   // plain text so the page can show it
  }
}

function textOutput(text) {
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.TEXT);
}

function jsonOutput(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
