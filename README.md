# Mapa CGM

React + Leaflet map of CCTV cameras (Google My Maps), Waze reports, live Montevideo buses and Acyclica
travel times. Operators share one live view: when someone marks an accident or stopped vehicle as
**Visto** or **No ubicable**, everyone sees who did it, the pin stops blinking and gets a green or red ring.
Opening an event's popup marks it as opened for everyone: the pin stops blinking and gets a light blue
ring until someone decides, and the popup lists who opened it ("Abierto por").
The search box in the top bar finds streets, street numbers, corners ("Rivera y Artigas") and places in
Montevideo through the free IDE Uruguay address API (direcciones.ide.uy, no key), and also lists matching
cameras. A picked place gets a pin and a popup with the five nearest cameras.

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
- **Local:** put the same three names in `.env` (see `.env.example`).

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

Polling pauses while the tab is hidden. Apps Script keeps the shared state without a database:

- one Script Property per event (`ev:<id>`), kept for 24 hours after the event was last seen. This is both
  the "Activos" list and the shared history.
- a CacheService copy of the whole list, so the frequent polls do not hit the Properties quota.
- Waze is refreshed at most once every 55 seconds, whichever operator polls first. Optionally add a
  time-driven trigger every minute on `refreshSharedEventsTrigger` so the history fills in when nobody is online.

## Local testing

`npm run dev` also starts `server/index.ts`, a local stand-in for Apps Script on port 8787. Vite forwards
`/api/gas` to it, and it answers `state`, reviews, `waze`, `kml`, `bus` and `tt` the same way Code.gs does,
keeping reviews in `.cache/` so a restart keeps them. Settings are in `.env` (see `.env.example`).

## Deploy

1. Deploy the backend (see "Deploy the backend (Apps Script)" below). The web app URL stays the same.
2. Push to `main`. The workflow in `.github/workflows/deploy-pages.yml` builds the app and publishes it to
   https://elhombrej.github.io/CGMmap/ (repository Settings > Pages > Source must be "GitHub Actions").

The old single-file page is kept at `/legacy/` (`public/legacy/index.html`).

### Deploy the backend (Apps Script)

Pushing to `main` only publishes the web page. The backend (`apps-script/*.gs`) has its own copy in the Apps
Script project and keeps running the old code until it is redeployed. Do this after any change in `apps-script/`.

With [clasp](https://github.com/google/clasp) (`apps-script/.clasp.json` already links the folder to the project):

```
npm install -g @google/clasp      # once
clasp login                       # once; opens the browser to sign in with the Google account that owns the project
cd apps-script
clasp push                        # uploads every .gs file (see .claspignore)
clasp deployments                 # lists the deployments; copy the id of the web app one
clasp deploy --deploymentId <id> --description "short note"
```

Always pass `--deploymentId`: a plain `clasp deploy` creates a new deployment with a new URL, and the app would
keep calling the old one. By hand it is the same: paste the `.gs` files into the Apps Script editor, then
Deploy > Manage deployments > edit the existing deployment > Version: New version.

If a change adds a feature the page depends on (for example the "relocate" action or the longer event retention),
the page works with the old backend but that feature does not, so redeploy right after publishing.
