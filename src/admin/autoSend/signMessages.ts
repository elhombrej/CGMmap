// What each road sign would show in an update: its text with the minutes in place, or why it is skipped. AutoSendPanel.tsx
// shows it. Nothing here talks to Omnia.
//
// A sign goes out whole or not at all: one missing or doubtful number skips all of it, as operators do with a family.

import type { TravelTimeColumn, TravelTimeTable } from "../../../shared/types";
import type { PublishedValue } from "../../travelTimes/publishCalculator";
import { isBlockedValue, type PublishResult, type RouteResult } from "../../travelTimes/publishDay";
import { routeLabel } from "../../travelTimes/shifts";
import { MONTEVIDEO_OFFSET_MILLISECONDS } from "../../travelTimes/timeWindow";

interface SignTemplate {
  name: string;
  // The pages the sign alternates, each with its lines. "{2.1a}" is the minutes of that route, and "{hora}" the hour of the update.
  pages: string[][];
}

// The texts of the templates "TdeV - …" of Omnia's library. VMS 1, 4 and 6 are as operators published them on 2026-12-31;
// José Freire is from the library's older template. Which route goes in each line was read from the names, so the CGM has to
// confirm it before anything is really sent (4.2a is "H. Yrigoyen" in the map and "Veracierto" on the sign).
const SIGN_TEMPLATES: SignTemplate[] = [
  {
    name: "Eduardo Acevedo (VMS 1)",
    pages: [
      ["Tiempos estimados a S. López:", "POR RAMBLA {2.1a}'", "POR SARMIENTO {2.1b}'"],
      ["Tiempos estimados a Coimbra:", "POR RAMBLA {2.2a}'", "POR SARMIENTO {2.2b}'"],
    ],
  },
  {
    name: "Tres Cruces (VMS 4)",
    pages: [
      ["Tiempos a Batlle y Ordóñez:", "por AV. ITALIA {4.1a}'", "por 8 DE OCTUBRE {4.1b}'"],
      ["Tiempos a Veracierto:", "por AV. ITALIA {4.2a}'", "por 8 DE OCTUBRE {4.2b}'"],
      // The sign's own template ends with a picture of the library.
      ["[Imagen fija de la plantilla]"],
    ],
  },
  {
    name: "José Freire",
    pages: [
      ["Tiempos de viaje", "actualizados a las {hora} h.", "a Cerro {5.1}'"],
      ["Por GARZÓN", "a Batlle y Ordóñez {5.2a}'", "a Lezica {5.2b}'"],
    ],
  },
  {
    name: "Marcelino Sosa (VMS 6)",
    pages: [
      ["Tiempos de viaje", "por Agraciada", "Actualizados a las {hora} h"],
      ["a PASO MOLINO {6.1}'", "a GARZÓN Y LEZICA {6.2}'", "a CERRO {6.3}'"],
    ],
  },
];

// Older than this, Acyclica's last reading no longer says how the street is now.
const MAXIMUM_READING_AGE_MILLISECONDS: number = 20 * 60000;
// A number that moved more than both of these since the previous update is not trusted.
const MAXIMUM_JUMP_MINUTES: number = 5;
const MAXIMUM_JUMP_PART: number = 0.5;
// Slots of 15 minutes between two updates.
const SLOTS_BETWEEN_UPDATES: number = 2;

export interface SignMessage {
  signName: string;
  // The text with the numbers there are; "XX" where one is missing.
  pages: string[][];
  // Why the sign would be skipped; empty when it would be sent.
  problems: string[];
}

function clockTime(timestamp: number): string {
  return new Date(timestamp + MONTEVIDEO_OFFSET_MILLISECONDS).toISOString().slice(11, 16);
}

function routeProblem(label: string, published: PublishedValue, previous: PublishedValue, column: TravelTimeColumn | undefined, now: number): string {
  if (column?.error) return `${label}: Acyclica no respondió`;
  if (isBlockedValue(published)) return `${label}: No publicar`;
  if (typeof published !== "number") return `${label}: sin dato`;
  if (!column?.lastReadingAt) return `${label}: no se sabe de qué hora es el dato`;
  if (now - column.lastReadingAt > MAXIMUM_READING_AGE_MILLISECONDS) return `${label}: el último dato es de las ${clockTime(column.lastReadingAt)}`;
  if (typeof previous === "number") {
    const jump: number = Math.abs(published - previous);
    if (jump > MAXIMUM_JUMP_MINUTES && jump > previous * MAXIMUM_JUMP_PART) return `${label}: pasó de ${previous} a ${published} min`;
  }
  return "";
}

// The messages of the update of `slot` ("17:00"), from the evening shift already calculated.
export function prepareSignMessages(result: PublishResult, table: TravelTimeTable, slot: string, now: number): SignMessage[] {
  const slotIndex: number = result.shiftSlots.indexOf(slot);
  return SIGN_TEMPLATES.map(({ name, pages }: SignTemplate) => {
    const problems: string[] = [];
    const filledPages: string[][] = pages.map((lines: string[]) =>
      lines.map((line: string) =>
        line.replace(/\{([^}]+)\}/g, (_match: string, field: string) => {
          if (field === "hora") return slot;
          const route: RouteResult | undefined = result.routeResults.find((candidate: RouteResult) => candidate.route.routeCode === field);
          const published: PublishedValue = route?.rows[slotIndex]?.published ?? null;
          const previous: PublishedValue = route?.rows[slotIndex - SLOTS_BETWEEN_UPDATES]?.published ?? null;
          const column: TravelTimeColumn | undefined = table.columns.find((candidate: TravelTimeColumn) => candidate.code.toLowerCase() === field);
          const problem: string = routeProblem(routeLabel(field), published, previous, column, now);
          if (problem) problems.push(problem);
          return typeof published === "number" ? String(published) : "XX";
        }),
      ),
    );
    return { signName: name, pages: filledPages, problems };
  });
}
