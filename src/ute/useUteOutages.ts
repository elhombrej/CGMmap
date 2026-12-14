// UTE power outages by urban zone, the "Zonas Urbanas" view of UTE's public map
// (https://www.ute.com.uy/institucional/ute/utei/mapa-interactivo-de-la-situacion-del-servicio-electrico).
//
// Two pieces, joined by the zone code (ID_ZONA):
//   - the zone outlines, a fixed file UTE has not changed since 2022, copied to public/data/ute-zonas-urbanas.json
//     (from https://apps2.ute.com.uy/SioEcseNew/Prod/Ecse/data/ZonasUrbanas.json, coordinates rounded to 5 decimals);
//   - the live numbers per zone, UTE's /SioServEcse/api/Ecse/ObtenerAfectacionesUrbanas. That service does not allow
//     other sites to read it from the browser, so it is read through Apps Script (?src=ute, apps-script/Feeds.gs)
//     or, in `npm run dev`, through server/index.ts.
//
// Each zone gets UTE's own colour level, from the share of its customers without power by an unplanned cut
// (ObtenerEstiloIntempestivo in UTE's funcionesEstilo.js): 1 none, 2 under 2 %, 3 from 2 %, 4 from 5 %, 5 (red) from 10 %.
// src/App.tsx polls with this hook while the "UTE" switch or its "Mantener zonas rojas" option is on, announces the
// zones that turn red (`onChange`), and MapView draws the zones.

import { useEffect, useRef, useState } from "react";
import type { LatitudeLongitude } from "../../shared/types";
import { fetchApiText } from "../api";

export type UteLevel = 1 | 2 | 3 | 4 | 5;

// UTE's fill colours for the five levels (coloresCategorias.css on UTE's map), drawn at 40 % opacity.
export const UTE_LEVEL_COLORS: Record<UteLevel, string> = {
  1: "#ffffff",
  2: "#339933",
  3: "#ffff66",
  4: "#ff9900",
  5: "#ff0000",
};

export const UTE_LEVEL_LABELS: Record<UteLevel, string> = {
  1: "Sin afectación",
  2: "Menos de 2 %",
  3: "De 2 % a 5 %",
  4: "De 5 % a 10 %",
  5: "10 % o más",
};

// One zone as the map uses it.
export interface UteZone {
  identifier: string;
  name: string;
  // Outer ring first, holes after, in [latitude, longitude].
  rings: LatitudeLongitude[][];
  center: LatitudeLongitude;
  level: UteLevel;
  // Share of the zone's customers without power by an unplanned cut, 0 to 100.
  affectedPercent: number;
  unplannedAffected: number;
  plannedAffected: number;
  totalCustomers: number;
  incidents: number;
  pendingNotices: number;
}

export interface UteOutageStatus {
  zones: UteZone[];
  redCount: number;
  // UTE's own update time of the numbers ("14/12/2026 11:45:39").
  updatedAtText: string;
  errorMessage: string;
  loadedAt: number | null;
}

// A zone that turned red, or stopped being red, between two polls.
export interface UteZoneChange {
  zone: UteZone;
  hasTurnedRed: boolean;
}

// One row of ObtenerAfectacionesUrbanas (only the fields used here).
interface UteAffectationRow {
  ID_ZONA: string;
  NOMBRE_ZONA: string;
  AFECTADOS_INTEMPESTIVOS: number;
  AFECTADOS_PROGRAMADOS: number;
  TOTAL_CLIENTES_DE_ZONA: number;
  INCIDENCIAS_EN_ZONA: number;
  AVISOS_PENDIENTES: number;
  LATITUD: number;
  LONGITUD: number;
  FECHA: string;
}

interface UteZoneOutlines {
  zones: Array<{ id: string; rings: LatitudeLongitude[][] }>;
}

// UTE's map refreshes on its own every few minutes; one minute is enough here, and Apps Script caches the answer.
const POLL_MILLISECONDS: number = 60000;

export function levelForPercent(affectedPercent: number): UteLevel {
  if (affectedPercent <= 0) return 1;
  if (affectedPercent < 2) return 2;
  if (affectedPercent < 5) return 3;
  if (affectedPercent < 10) return 4;
  return 5;
}

// The outlines are fetched once per page and shared by every poll.
let outlinesRequest: Promise<Map<string, LatitudeLongitude[][]>> | null = null;
function loadOutlines(): Promise<Map<string, LatitudeLongitude[][]>> {
  outlinesRequest ??= fetch(`${import.meta.env.BASE_URL}data/ute-zonas-urbanas.json`)
    .then((response: Response) => {
      if (!response.ok) throw new Error(`zonas HTTP ${response.status}`);
      return response.json() as Promise<UteZoneOutlines>;
    })
    .then((outlines: UteZoneOutlines) => new Map(outlines.zones.map((zone) => [zone.id, zone.rings])))
    .catch((error: unknown) => {
      outlinesRequest = null; // try again on the next poll
      throw error;
    });
  return outlinesRequest;
}

// Keeps the latest zones while `isEnabled`, and calls `onChange` with the zones that turned red or stopped being
// red since the previous poll. The first poll after switching on reports nothing: red zones already there are
// simply drawn, so opening the map does not raise a burst of old alerts.
export function useUteOutages(isEnabled: boolean, onChange: (changes: UteZoneChange[]) => void): UteOutageStatus {
  const [status, setStatus] = useState<UteOutageStatus>({ zones: [], redCount: 0, updatedAtText: "", errorMessage: "", loadedAt: null });
  const onChangeReference = useRef(onChange);
  onChangeReference.current = onChange;

  useEffect(() => {
    if (!isEnabled) {
      setStatus({ zones: [], redCount: 0, updatedAtText: "", errorMessage: "", loadedAt: null });
      return;
    }
    let isCancelled: boolean = false;
    let previousRed: Set<string> | null = null;
    const poll = async (): Promise<void> => {
      try {
        const [outlines, text] = await Promise.all([loadOutlines(), fetchApiText("ute", {}, 30000)]);
        if (isCancelled) return;
        const rows: UteAffectationRow[] = JSON.parse(text) as UteAffectationRow[];
        const zones: UteZone[] = [];
        rows.forEach((row: UteAffectationRow) => {
          const rings: LatitudeLongitude[][] | undefined = outlines.get(row.ID_ZONA);
          if (!rings) return; // a zone without an outline cannot be drawn (UTE's map skips it too)
          const affectedPercent: number = row.TOTAL_CLIENTES_DE_ZONA ? (row.AFECTADOS_INTEMPESTIVOS * 100) / row.TOTAL_CLIENTES_DE_ZONA : 0;
          zones.push({
            identifier: row.ID_ZONA,
            name: row.NOMBRE_ZONA.toUpperCase(),
            rings,
            center: [row.LATITUD, row.LONGITUD],
            level: levelForPercent(affectedPercent),
            affectedPercent,
            unplannedAffected: row.AFECTADOS_INTEMPESTIVOS,
            plannedAffected: row.AFECTADOS_PROGRAMADOS,
            totalCustomers: row.TOTAL_CLIENTES_DE_ZONA,
            incidents: row.INCIDENCIAS_EN_ZONA,
            pendingNotices: row.AVISOS_PENDIENTES,
          });
        });
        const redNow: Set<string> = new Set(zones.filter((zone: UteZone) => zone.level === 5).map((zone: UteZone) => zone.identifier));
        const changes: UteZoneChange[] = previousRed === null
          ? []
          : zones
            .filter((zone: UteZone) => redNow.has(zone.identifier) !== previousRed!.has(zone.identifier))
            .map((zone: UteZone) => ({ zone, hasTurnedRed: redNow.has(zone.identifier) }));
        previousRed = redNow;
        setStatus({ zones, redCount: redNow.size, updatedAtText: rows[0]?.FECHA ?? "", errorMessage: "", loadedAt: Date.now() });
        if (changes.length) onChangeReference.current(changes);
      } catch (error) {
        if (!isCancelled) setStatus((previous: UteOutageStatus) => ({ ...previous, errorMessage: error instanceof Error ? error.message : String(error) }));
      }
    };
    void poll();
    const timer: number = window.setInterval(() => void poll(), POLL_MILLISECONDS);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [isEnabled]);

  return status;
}
