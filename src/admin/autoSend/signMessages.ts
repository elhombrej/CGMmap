// What each road sign would show in an update: its text with the minutes in place, or why it is skipped. AutoSendPanel.tsx
// shows it, and ManualSendPanel.tsx sends one by hand. Nothing here talks to Omnia.
//
// A sign goes out whole or not at all: one missing or doubtful number skips all of it for that half hour, and the other signs
// still go out. Joaquin confirmed the rule for "No publicar" on 2026-12-31: if one route of the 2 has it, no route of the 2 goes out.

import type { TravelTimeColumn, TravelTimeTable } from "../../../shared/types";
import type { PublishedValue } from "../../travelTimes/publishCalculator";
import { isBlockedValue, type PublishResult, type RouteResult } from "../../travelTimes/publishDay";
import { routeLabel } from "../../travelTimes/shifts";
import { MONTEVIDEO_OFFSET_MILLISECONDS } from "../../travelTimes/timeWindow";

// Stands for a page that is a picture of the template and has no text to fill in.
export const PICTURE_PAGE_TEXT: string = "[Imagen fija de la plantilla]";

export interface SignTemplate {
  name: string;
  // The sign's number in Omnia and its template in Omnia's library; null while the CGM has not confirmed them.
  omnia: { signId: number; libraryId: number } | null;
  // The pages the sign alternates, each with its lines. "{2.1a}" is the minutes of that route, and "{hora}" the hour of the update.
  pages: string[][];
}

// The texts of the templates "TdeV - …" of Omnia's library. VMS 1, 4 and 6 are as operators published them on 2026-12-31;
// José Freire is from the library's older template. Which route goes in each line was read from the names, so the CGM has to
// confirm it before anything is really sent (4.2a is "H. Yrigoyen" in the map and "Veracierto" on the sign).
export const SIGN_TEMPLATES: SignTemplate[] = [
  {
    name: "Eduardo Acevedo (VMS 1)",
    omnia: { signId: 1, libraryId: 358 },
    pages: [
      ["Tiempos estimados a S. López:", "POR RAMBLA {2.1a}'", "POR SARMIENTO {2.1b}'"],
      ["Tiempos estimados a Coimbra:", "POR RAMBLA {2.2a}'", "POR SARMIENTO {2.2b}'"],
    ],
  },
  {
    name: "Tres Cruces (VMS 4)",
    omnia: { signId: 4, libraryId: 356 },
    pages: [
      ["Tiempos a Batlle y Ordóñez:", "por AV. ITALIA {4.1a}'", "por 8 DE OCTUBRE {4.1b}'"],
      ["Tiempos a Veracierto:", "por AV. ITALIA {4.2a}'", "por 8 DE OCTUBRE {4.2b}'"],
      // The sign's own template ends with a picture of the library.
      [PICTURE_PAGE_TEXT],
    ],
  },
  {
    name: "José Freire",
    omnia: null,
    pages: [
      ["Tiempos de viaje", "actualizados a las {hora} h.", "a Cerro {5.1}'"],
      ["Por GARZÓN", "a Batlle y Ordóñez {5.2a}'", "a Lezica {5.2b}'"],
    ],
  },
  {
    name: "Marcelino Sosa (VMS 6)",
    omnia: { signId: 6, libraryId: 481 },
    pages: [
      ["Tiempos de viaje", "por Agraciada", "Actualizados a las {hora} h"],
      ["a PASO MOLINO {6.1}'", "a GARZÓN Y LEZICA {6.2}'", "a CERRO {6.3}'"],
    ],
  },
];

// Puts a value in each "{…}" of the template.
export function fillTemplate(template: SignTemplate, valueOfField: (field: string) => string): string[][] {
  return template.pages.map((lines: string[]) => lines.map((line: string) => line.replace(/\{([^}]+)\}/g, (_match: string, field: string) => valueOfField(field))));
}

// The routes of the sign, in the order of its text: ["2.1a", "2.1b", …].
export function templateRoutes(template: SignTemplate): string[] {
  return [...template.pages.flat().join("\n").matchAll(/\{([^}]+)\}/g)].map((match: RegExpMatchArray) => match[1]).filter((field: string) => field !== "hora");
}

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
  return SIGN_TEMPLATES.map((template: SignTemplate) => {
    const problems: string[] = [];
    const pages: string[][] = fillTemplate(template, (field: string) => {
      if (field === "hora") return slot;
      const route: RouteResult | undefined = result.routeResults.find((candidate: RouteResult) => candidate.route.routeCode === field);
      const published: PublishedValue = route?.rows[slotIndex]?.published ?? null;
      const previous: PublishedValue = route?.rows[slotIndex - SLOTS_BETWEEN_UPDATES]?.published ?? null;
      const column: TravelTimeColumn | undefined = table.columns.find((candidate: TravelTimeColumn) => candidate.code.toLowerCase() === field);
      const problem: string = routeProblem(routeLabel(field), published, previous, column, now);
      if (problem) problems.push(problem);
      return typeof published === "number" ? String(published) : "XX";
    });
    return { signName: template.name, pages, problems };
  });
}
