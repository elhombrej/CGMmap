// Whether a permitted work (ViaPublicaWork) is in force at a given moment. App uses it so "Posible evento
// previsto" only shows when the work could really explain the stopped vehicle or the congestion: inside its
// dates, inside its daily hours ("de 07:00 a 17:00"), and on its days ("lunes a viernes").
//
// The intranet gives the dates in a structured form (startDate / endDate) and as text (dateText, for example
// "23/11/26 - 18/12/26 de 07:00 a 17:00"); the free description sometimes repeats the hours. All of them are
// read; anything that cannot be read does not rule the work out, so an unusual format errs on showing it.

import type { ViaPublicaWork } from "./viaPublica";

const MINUTES_PER_DAY: number = 24 * 60;

// "2026-11-23", "2026-11-23T00:00:00", "23/11/2026", "23/11/26" or "23-11-26" -> local midnight of that day.
function parseDay(text: string): Date | null {
  const isoMatch: RegExpMatchArray | null = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  const dayFirstMatch: RegExpMatchArray | null = text.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (!dayFirstMatch) return null;
  const year: number = Number(dayFirstMatch[3]) < 100 ? 2000 + Number(dayFirstMatch[3]) : Number(dayFirstMatch[3]);
  return new Date(year, Number(dayFirstMatch[2]) - 1, Number(dayFirstMatch[1]));
}

// Every date written in a text, in order.
function findDays(text: string): Date[] {
  const matches: RegExpMatchArray | null = text.match(/\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/g);
  return (matches ?? []).map(parseDay).filter((day): day is Date => day !== null && !Number.isNaN(day.getTime()));
}

// Daily hour windows such as "de 07:00 a 17:00", "07:00 - 17:00", "7 a 17 hs" or "22hs a 6hs", in minutes since midnight.
function findHourWindows(text: string): Array<[number, number]> {
  const windows: Array<[number, number]> = [];
  const pattern: RegExp = /(\d{1,2})(?::(\d{2}))?\s*(?:hs?\.?|horas)?\s*(?:a|al|-|–|hasta)\s*(\d{1,2})(?::(\d{2}))?\s*(hs?\.?|horas)?/gi;
  for (const match of text.matchAll(pattern)) {
    const hasMinutes: boolean = match[2] !== undefined || match[4] !== undefined;
    const hasHourWord: boolean = /h/i.test(match[0]);
    if (!hasMinutes && !hasHourWord) continue;   // "3 a 5" alone could be anything, not hours
    const startHour: number = Number(match[1]);
    const endHour: number = Number(match[3]);
    if (startHour > 24 || endHour > 24) continue;
    // Skip the parts of a date such as "23/11/26 - 18/12/26": the hour must not touch a slash.
    const before: string = text.slice(Math.max(0, (match.index ?? 0) - 1), match.index ?? 0);
    if (before === "/" || /^\d{1,2}[/-]/.test(text.slice((match.index ?? 0) + match[0].length))) continue;
    windows.push([startHour * 60 + Number(match[2] ?? 0), endHour * 60 + Number(match[4] ?? 0)]);
  }
  return windows;
}

function isInsideWindow(minuteOfDay: number, [start, end]: [number, number]): boolean {
  if (start === end) return true;
  if (start < end) return minuteOfDay >= start && minuteOfDay < end;
  return minuteOfDay >= start || minuteOfDay < end;   // overnight, for example 22:00 a 06:00
}

// "lunes a viernes", "de lunes a sábado", "sábados y domingos", "fines de semana": the days the work runs, or null when the text does not say.
const WEEKDAY_NAMES: string[] = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

function findWeekdays(text: string): Set<number> | null {
  const plain: string = text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (/fines? de semana/.test(plain)) return new Set([0, 6]);
  const rangeMatch: RegExpMatchArray | null = plain.match(/(domingo|lunes|martes|miercoles|jueves|viernes|sabado)s?\s+(?:a|al)\s+(domingo|lunes|martes|miercoles|jueves|viernes|sabado)/);
  if (!rangeMatch) return null;
  const days: Set<number> = new Set();
  let day: number = WEEKDAY_NAMES.indexOf(rangeMatch[1]);
  const lastDay: number = WEEKDAY_NAMES.indexOf(rangeMatch[2]);
  for (let step = 0; step < 7; step++) {
    days.add(day);
    if (day === lastDay) break;
    day = (day + 1) % 7;
  }
  return days;
}

export function isWorkInForce(work: ViaPublicaWork, moment: Date): boolean {
  const scheduleText: string = `${work.dateText} ${work.description}`;
  const today: Date = new Date(moment.getFullYear(), moment.getMonth(), moment.getDate());

  // Dates: the structured ones first, else the first and last dates written in the date text.
  const textDays: Date[] = findDays(work.dateText);
  const firstDay: Date | null = parseDay(work.startDate) ?? textDays[0] ?? null;
  const lastDay: Date | null = parseDay(work.endDate) ?? (textDays.length > 1 ? textDays[textDays.length - 1] : null);
  if (firstDay && today < firstDay) return false;
  if (lastDay && today > lastDay) return false;

  const weekdays: Set<number> | null = findWeekdays(scheduleText);
  if (weekdays && !weekdays.has(moment.getDay())) return false;

  const windows: Array<[number, number]> = findHourWindows(scheduleText);
  if (windows.length) {
    const minuteOfDay: number = (moment.getHours() * 60 + moment.getMinutes()) % MINUTES_PER_DAY;
    if (!windows.some((window: [number, number]) => isInsideWindow(minuteOfDay, window))) return false;
  }
  return true;
}
