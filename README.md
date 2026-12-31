# Mapa CGM

React + Leaflet map of CCTV cameras (Google My Maps), Waze reports, live Montevideo buses and Acyclica
travel times. Operators share one live view: when someone marks an accident or stopped vehicle as
**Visto** or **No ubicable**, everyone sees who did it, the pin stops blinking and gets a green or red ring.
Opening an event's popup marks it as opened for everyone: the pin stops blinking and gets a light blue
ring until someone decides, and the popup lists who opened it ("Abierto por").
Omnia controllers work the same way: opening one gives it a light blue ring, and **Encendido** / **Apagado** in its popup a
green or red one. A mark belongs to one failure: it stays, for days if needed, until someone changes it, clicks "Quitar
marca", or the controller comes back (`src/controllers/controllerMarks.ts`). The marks of today's earlier failures are then
listed in its "Detalle" as information. The marks do not change Omnia, and a controller out of "On" keeps blinking under
its ring.
The search box in the top bar finds streets, street numbers, corners ("Rivera y Artigas") and places in
Montevideo through the free IDE Uruguay address API (direcciones.ide.uy, no key), and also lists matching
cameras. A picked place gets a pin and a popup with the five nearest cameras.

## Announcements

`src/components/OttoUpdateDialog.tsx` introduces the OTTO update, with confetti, the first time each browser opens the map
with it, unless the operator is already signed in to OTTO. "Recientes" then keeps a reminder to sign in to OTTO, until the operator signs in or clears it; "Listo" points out the "Buses OTTO" row for three
seconds (`src/components/SwitchSpotlight.tsx`; in local development the Waze row stands in for it where OTTO is out of reach).

## Vote for the application's name

The button at the bottom right of the map (`src/components/NameVotePanel.tsx`) opens by itself on every visit. Each operator has one
vote, by name, and can propose names (up to 30 in the list). It shows who voted for each one and its percentage; who proposed a name is not
stored. The votes are Script Properties `nv:...` with no expiry (`apps-script/NameVote.gs`), read with `?src=namevote` every 15 seconds
while the panel is open. Names are taken out in the admin site.

## Slow traffic

"Avisar demoras", in the Waze options of the left panel, has a switch per Waze level, 1 to 5, with only 4 (almost stopped) on
by default; 5 is a blocked street. The congestion lines of the chosen levels, and the drivers' traffic reports, bring a pop-up and an item in
"Recientes" inside the chosen area when some part of them is within 200 m of a camera (`src/waze/useSlowTrafficNotices.ts`).
"Solo calles con ómnibus", on by default, leaves out streets without a bus route (`src/waze/useBusStreetNotices.ts`, from the IM's transport layer; outside the
IM network every street notifies). Levels 1 to 4 also need a delay of at least a minute,
and what Waze has had for more than 12 hours brings none. Each demora is remembered like an incident and announced once: streets
that touch are one incident, such as the blocks of a street market, and so is what is on the same street within 500 m, until 3 hours after Waze drops it. It works
with those kinds hidden on the map ("Qué mostrar", where baches, peligros and clima are off by default).

## Pins and lines under the mouse

Pins and buses grow and lines thicken under the mouse. Lines take it from 10 px on each side, buses from 9. Cameras and ordinary Waze reports
that are too close together move apart while the mouse rests on them, only at the maximum zoom (`src/map/hoverSpread.ts`); accidents, traffic lights
and the other important pins fold into a bubble instead (`src/map/overlapFan.ts`).

At the farthest zoom, the one that shows the whole city, the cameras are hidden; one step closer they appear. The options of
"Cámaras" in the left panel turn that off (`hideCamerasWhenFarthest`, `src/map/MapView.tsx`).

## Traffic lights from the sheet

The map shows a row of the intake sheet only while its "SEMÁFORO: solucionado - status actual" cell is empty. With anything
written there, even "-", its pin, its notice and its row in the drawer go within about a minute
(`src/trafficLights/useTrafficLightReports.ts`). A corner stays while another of its rows is still empty.

## Bus cameras

The "Buses OTTO" switch of the left panel shows the buses with live cameras and opens their drawer
(`src/components/BusCamerasDrawer.tsx`). They come from the OTTO platform (`10.210.2.112`, only inside the CGM network),
which has its own users. While the switch is on, the map signs in by itself with a shared account that no other computer with the map is using
(`src/busCameras/ottoAccounts.ts`, `apps-script/OttoAccounts.gs`): it asks to keep it every minute, a computer that is turned off
frees it in three, and one that OTTO refuses, or whose session it closes within ten minutes, rests for fifteen while the next is tried. With all of
them in use the map waits for one. Under "Cuenta de OTTO" the operator can use their own account instead, which goes only to
that server and lasts until the tab closes, or turn the shared ones off. A click on a bus opens its camera in the drawer, with one or two cameras per row, where the picture can be copied.
The wheel zooms in on the picture, dragging a rectangle fills the camera with it, and the wheel goes back. The videos
of the drawer play until their camera is closed, also with the page out of view, and open again by
themselves when they are cut, with the last picture on screen meanwhile. Between 800 and 300 m before the selected point a
new connection opens behind the picture and replaces the old one (`src/busCameras/busVideoPlayer.ts`). The chosen bus stays marked, with its route, through a reload or a loss of signal, and a new
version of the page waits until the cameras are closed. The page reads
the server directly, so Edge or Chrome asks once for access to the local network.

Every open camera is recorded on the operator's computer, the last hour of it, through cuts and reloads. "Descargar grabación" saves the
recording as an MP4 file, and closing the camera deletes it. The recording is a copy of the bytes that the player downloads
(`src/busCameras/cameraRecorder.ts`), kept in the browser's IndexedDB; `src/busCameras/recordingFile.ts` writes the file.

The switch only appears on computers that reach that server. The drawer is hidden while it has no camera. It opens beside the others, and closes the left panel
when the map would run out of room.

Two independent options say which buses are drawn; with neither in use, and no notices to look for, no bus is requested:

- "Mostrar todos en el mapa": every connected bus, in purple.
- "Mostrar los que van al punto elegido": the buses on their way to the selected Waze report, event, controller or traffic light, in orange, up to
  5 km before it (`src/busCameras/approachingBuses.ts`). Each has a dotted line to the incident and a row in the
  detail drawer, which goes to the bus on the map; with none on its way, it says so there. Its camera says "Cerca del punto" in the last 300 m. It joins the line of each bus in the city's feed with the paths of
  the Intendencia's transport layer, which only answers inside its network.

"Avisar si un bus va a un incidente sin ver" (on by default) puts a notice in "Recientes" when a camera bus is between 500 and
1500 m, along its route, from an accident or stopped vehicle that nobody marked (`src/busCameras/useBusNotices.ts`). A click
opens the incident and the camera of the bus. "Avisar si un bus va a un controlador caído sin marcar" (also on by default) does
the same for every controller out of "On" until somebody marks its current failure **Encendido** or **Apagado**
(`src/busCameras/downControllers.ts`), with a sound and a pop-up at most every 30 minutes per controller. Those buses are not
recorded. The traffic lights of the sheet never bring a notice. For the notices the positions are asked for every 20 seconds with nothing drawn.

Of the two, only the second one is on by default. A third option, also on by default, draws the route of every bus with an open camera as a dotted line. Those buses stay on the map,
marked, until their camera is closed.

Each bus reports about once a minute, and the report arrives up to a minute late. So the buses whose route is known (the
chosen one and those on their way to the point) are drawn where they should be now: moved along the route at the average
speed of their last reports, for up to 90 seconds (`src/busCameras/positionEstimate.ts`).

While buses are drawn, OTTO is asked every 5 seconds and the city's feed every 10 (through the shared Apps Script copy).

Only the dev site keeps a log of those requests and of page errors, without passwords, keys or user names
(`src/diagnosticLog.ts`, `apps-script/DiagnosticLog.gs`). It lasts 6 hours and is read with a key that is not in this repository.

## Sign-in

The map opens on a login page (`src/components/LoginGate.tsx`). The user and password are checked by the
server, never in the page: `POST {"action":"login"}` answers a signed token (12 hours), and every other
request carries it as `token`; without a valid one Apps Script (`apps-script/Auth.gs`) and the local
stand-in (`server/index.ts`) refuse to serve anything.

- **Deployed site:** `AUTH_USER`, `AUTH_PASSWORD` (the Omnia credentials) and `AUTH_SECRET` (signs tokens;
  changing it signs everybody out) are Script Properties. The Script Properties screen is read-only once the
  project has more than 50 properties (the shared events), so set them with `setupAuth` in `apps-script/Auth.gs`:
  type the real values in the Apps Script editor, run it once, put the placeholders back, and check with
  `checkAuthSetup`. Until all three exist nobody can sign in. Set them **before** the
  deploy of this version reaches the live deployment. `public/legacy/` has no sign-in and stops working.
- **Omnia:** the map signs in to Omnia by itself (`src/controllers/omniaSession.ts`) with the account the server gives to
  a signed-in page (`POST {"action":"omniaLogin"}`): `OMNIA_USER` / `OMNIA_PASSWORD` if they exist (set with
  `setupOmniaAccount`), otherwise `AUTH_USER` / `AUTH_PASSWORD`. Anyone signed in to the map can read that account.
- **OTTO:** the shared accounts are the Script Property `OTTO_ACCOUNTS`, set with `setupOttoAccounts` in
  `apps-script/OttoAccounts.gs` like `setupAuth` above. Anyone signed in to the map can read them.
- **Admin site:** its own account, `ADMIN_USER` / `ADMIN_PASSWORD`, set with `setupAdminAccount` in `apps-script/Auth.gs` like
  `setupAuth` above. Its token carries an admin role that the operators' one does not have.
- **Local:** put the same three names in `.env` (see `.env.example`).

## Admin site

https://elhombrej.github.io/CGMmap/admin/ is the operators' map plus an "Administración" section in the left panel
(`src/admin/`). It lives in the `admin` branch, which is `main` plus the admin site, built with `VITE_SITE_KIND=admin`. It has
its own Apps Script deployment, over the same live data. Every push to `main` also rebuilds it with `main` merged in, so the
updates of the map reach it by themselves. If the two stop merging, the run warns and `main` has to be merged into `admin` by
hand. `/CGMmap/dev/admin/` is the same for the `dev` branch.

The admin code does not go into `main`: start changes to it from `admin`, and changes to the map from `main`. The two deploy
files must be the same in `main`, `admin` and `dev`, because a push runs the copy in the pushed branch.

The operators' build leaves `src/admin/` out, but the repository and both pages are public, so that alone protects nothing.
What a tool may do is checked by the server: its action goes in `ADMIN_ACTIONS` (`apps-script/Admin.gs`), which refuses any
token without the admin role. To add a tool, write that action and its component in `src/admin/AdminTools.tsx`.

"Para publicar" has "Modo automático" there (`src/admin/autoSend/`), kept by `apps-script/AutoSend.gs`. For now it is a
rehearsal: with the page open, every half hour from 16:30 to 20:00 it shows what each road sign would get, and sends nothing. A
sign is skipped when one of its numbers is missing, "No publicar", from a reading older than 20 minutes, or very different from
the previous update.

"Enviar a mano", in the same place, really sends one sign's message to Omnia (`src/admin/autoSend/omniaSigns.ts`), with the
requests of Omnia's own window. "Preparar" writes the text in Omnia's editor, which the road does not show, and "Enviar a
Omnia" puts it in the sign's queue; then the queue is read to confirm it. It asks for a start at least 10 minutes away, so a
test can be deleted in Omnia first. A sign with one route in "No publicar" cannot be sent. The user signed in to Omnia in that
browser must be allowed to send messages. José Freire is left out until its number in Omnia is confirmed.

To try it locally, set `ADMIN_USER` and `ADMIN_PASSWORD` in `.env` and run `VITE_SITE_KIND=admin npm run dev`.

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:5173. To try two users on one machine, open a second window at
http://127.0.0.1:5173 (a different origin, so it asks for a different name).

## How it fits together

```
Browser (React, src/, hosted on GitHub Pages)  --polling-->  Apps Script (apps-script/Code.gs)  -->  Waze, My Maps, IM buses, Acyclica
```

GitHub Pages only serves static files and Apps Script cannot hold a WebSocket open, so the app polls:

- `?src=state` every 5 seconds: tracked accidents and stopped vehicles with their reviews, and who is online.
- `?src=waze` every 60 seconds: the raw Waze feed, parsed in the browser (`shared/wazeParser.ts`).
- `POST` with `{"action":"view", ...}` the first time each person opens an event's popup.
- `POST` with `{"action":"review", ...}` when someone clicks Visto or No ubicable. It is sent as
  `text/plain` so the browser makes no CORS preflight.

"Actividad en vía pública" (street works and closures, `src/viaPublica/`) is the one source that does
not go through Apps Script: `intranet.imm.gub.uy` only resolves inside the Intendencia's network, so the
operator's browser fetches it directly every 5 minutes while the layer is on. If the browser cannot read
it (outside the IMM network, or the intranet refuses cross-site requests), the drawer links to the API URL
and accepts the answer pasted in.

- `POST` with `{"action":"controllerMark", ...}` when someone opens a controller or marks it On or Off, and with
  `{"action":"controllerMarkReset", ...}` when a browser that reads Omnia sees that the failure behind a mark is over.

Polling pauses while the tab is hidden. Apps Script keeps the shared state without a database:

- one Script Property per event (`ev:<id>`), kept a little over 3 hours after the event was last seen, so a
  report that Waze sends again still finds its incident (`src/waze/eventGroups.ts`).
- one Script Property per marked controller (`cm:<Omnia id>`, `apps-script/ControllerMarks.gs`), with no expiry, and one
  with today's earlier marks (`cmh:<Omnia id>`).
- a CacheService copy of the whole list, so the frequent polls do not hit the Properties quota.
- Waze is refreshed at most once every 55 seconds, whichever operator polls first. Optionally add a
  time-driven trigger every minute on `refreshSharedEventsTrigger` so the history fills in when nobody is online.

## Herramientas

The sidebar tiles open their own right drawers, which load their information as soon as they are opened:

- **Tiempos de viaje:** the minutes to publish and the raw Acyclica table.
- **"Se retiró":** an accident or stopped vehicle that leaves Waze goes off the map and the report at once. One that an
  operator marks with the button in "Detalle" (`action: "solve"`, shared, with "Deshacer") leaves the report and stays
  faded on the map for 10 minutes, so it can be taken back. A later Waze report there is a new incident, with its own
  notice, unless Waze only dropped it for less than 10 minutes. In a Waze report of a traffic light the button is "Ya
  funciona": it takes the fault off everyone's map.
- **Accident or stopped vehicle:** "Cambiar a accidente" / "Cambiar a vehículo detenido" in "Detalle" changes what an
  incident is for everyone (`action: "changeKind"`, `src/waze/incidentKind.ts`). Waze's own kind is kept apart, so the
  next refresh does not undo it, and another Waze report of the same incident gets the changed kind too.
- **Reporte de comunicación:** two tabs in a drawer that can be resized and opens on the first one.
  - **Documento:** the daily "Reporte de tránsito" for the 16:45 and 17:30 deliveries, one document shared by
    everybody, downloaded as Word or PDF (`src/dayReport/`). Date, time and travel times fill in by themselves, and a
    download reads the latest travel times first.
    Controllers that are off or flashing and accidents marked "Visto" and still active in Waze go in alone, and leave
    when they end, unless an operator added them; the rest of the day is offered to
    add with a click, and congestions and stopped vehicles have "Agregar al reporte" in "Detalle", Monday to Friday until 18:00.
    The "Afectación" of an accident says what it blocks and in which direction ("Obstruye 2 carriles al Norte"): the
    same two dropdowns as in its "Detalle" on the map, filled in the same way and shared by everybody in both places.
    The "Motivo" of a traffic light starts empty: the operator picks it from a list or writes another one.
    The day's events, controllers and edits are Script Properties `dr:<day>:...` (`apps-script/DayReport.gs`), read
    with `?src=dayreport` and deleted on a later day. The controllers come from browsers with the CGM Conector.
  - **Tiempos:** six routes, one value per minute for the last 10 minutes.
- **Validar planes** (needs CGM Conector): the signal plan each corner of the
  operators' sheet was running at 08:00 or 17:00 today, against the expected one. The corners and expected
  plans are in `src/planCheck/expectedPlans.ts`; edit that file when the sheet changes. "Copiar columna"
  pastes the 1 / 0 column and the operator's name into the sheet, "Copiar correo" the exceptions table
  into Outlook.

## Local testing

`npm run dev` also starts `server/index.ts`, a local stand-in for Apps Script on port 8787. Vite forwards
`/api/gas` to it, and it answers `state`, reviews, `waze`, `kml`, `bus` and `tt` the same way Code.gs does,
keeping reviews in `.cache/` so a restart keeps them. Settings are in `.env` (see `.env.example`).

## Deploy

Pushing to `main` deploys both halves, each by its own workflow in `.github/workflows/`:

- **Web page** (`deploy-pages.yml`): builds the app and publishes it to https://elhombrej.github.io/CGMmap/
  (repository Settings > Pages > Source must be "GitHub Actions"). `dev` publishes the test site at `/CGMmap/dev/`.
- **Backend** (`deploy-apps-script.yml`): when a push changes `apps-script/`, it runs `clasp push`, creates a
  numbered Apps Script version and points the branch's deployment at it. `main` updates the live deployment the
  operators use; `dev` updates a separate test deployment the dev site calls, so a backend change can be tried
  there first. The web app URLs never change.

Before a release, raise the version (`npm version <number> --no-git-tag-version`) and add what changed to
`src/versionChanges.ts`, in Spanish and in the operators' words: the button beside the version in the top bar shows that
list. The build warns when the version has no entry.

Nothing else to do by hand. To check a backend deploy, open the repository's Actions tab > "Deploy Apps Script", or run
`clasp deployments` from `apps-script/`: the newest version's description is the commit message.

The old single-file page is kept at `/legacy/` (`public/legacy/index.html`).

### Backend deploy fails

The workflow needs the repository secret `CLASPRC_JSON`: the full contents of `~/.clasprc.json` from a machine where
`clasp login` was run with the Google account that owns the script. If the job stops at "Write clasp login", the
secret is missing; if Google revoked the login, run `clasp login` again and replace the secret.

As a fallback, deploy by hand with [clasp](https://github.com/google/clasp) (`apps-script/.clasp.json` links the
folder to the project):

```
npm install -g @google/clasp
clasp login                       # opens the browser to sign in with the Google account that owns the project
cd apps-script
clasp push
clasp deployments                 # copy the id of the web app deployment
clasp deploy --deploymentId <id> --description "short note"
```

Always pass `--deploymentId`: a plain `clasp deploy` creates a new deployment with a new URL, and the app would keep
calling the old one. Do it from a clean checkout of the branch you are shipping, never from an old or half-edited
copy: `clasp push` overwrites the live code with whatever is in the folder.
