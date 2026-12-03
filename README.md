# Mapa CGM

React + Leaflet map of CCTV cameras (Google My Maps), Waze reports, live Montevideo buses and Acyclica
travel times. Operators share one live view: when someone marks an accident or stopped vehicle as
**Visto** or **No ubicable**, everyone sees who did it, the pin stops blinking and gets a green or red ring.

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:5173. To try two users on one machine, open a second window at
http://127.0.0.1:5173 (a different origin, so it asks for a different name).

## How it fits together

```
Browser (React, src/)  <-- WebSocket /ws + /api -->  Node server (server/)  -->  Apps Script (apps-script/Code.gs)  -->  Waze, My Maps, IM buses, Acyclica
```

- `server/index.ts` polls Waze once a minute for everybody and pushes the parsed feed over the WebSocket.
- `server/eventTracker.ts` keeps accidents and stopped vehicles, with their reviews, for 24 hours after they
  were last seen. This is both the "Activos" list and the shared history.
- `server/sharedCache.ts` is the store: memory plus a JSON snapshot in `.cache/` every 5 seconds, so a
  restart keeps the shift's reviews. There is no database.
- `/api/kml`, `/api/bus` and `/api/tt` proxy Apps Script with short shared caches, so many operators cause one upstream call.
- The Apps Script backend is unchanged and still holds every secret.

## Production on one machine

```bash
npm run build
npm start
```

This serves the built app and the API from http://localhost:8787. Settings are in `.env` (see `.env.example`).

The old single-file page is kept in `legacy/index.html`.
