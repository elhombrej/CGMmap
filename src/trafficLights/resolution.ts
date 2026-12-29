// Decides whether a traffic-light report still counts as open. The intake sheet is never written. A row with
// anything in its status column is answered and leaves the map (isAnswered). A row still without one is treated as
// solved when a fix recorded at the same corner is later than it, or when an operator marked it here. Used by useTrafficLightReports.ts, which also stores and shares the marks.

// "new": nobody handled it yet. "in_progress": derived, waiting for works, power cut… "resolved": fixed.
export type TrafficLightStatusKind = "new" | "in_progress" | "resolved";

// What an operator decided about one report. "solved": show it green. "hidden": removed from the map and the
// notices. "open": keep it open even if the corner has a later fix. "auto": forget earlier decisions.
// "seen": someone is on it ("Visto"); it stays open, and new reports at the same corner are not announced again
// while the corner is open (useTrafficLightReports.ts).
export type TrafficLightMarkState = "solved" | "hidden" | "open" | "auto" | "seen";

export interface TrafficLightMark {
  state: TrafficLightMarkState;
  at: number;
  by: string;
}

export type TrafficLightMarks = Record<string, TrafficLightMark>;

// Uruguay is UTC-3 all year.
const MONTEVIDEO_OFFSET_MILLISECONDS: number = -3 * 3600000;
const DAY_MILLISECONDS: number = 24 * 3600000;

// Whether the status column of the sheet has anything, whatever it says ("Solucionado…", "Controlador ok",
// "Derivado…", even a lone "-"). An answered report leaves the map at once: only empty cells are shown.
export function isAnswered(status: string): boolean {
  return status.trim() !== "";
}

// The free-text status column -> the three states the map uses.
export function classifyStatus(status: string): TrafficLightStatusKind {
  const text: string = status.toLowerCase().trim();
  if (/^(solucionad|funcionand|funcionan? ok|controlador ok|encendid|normal)/.test(text)) return "resolved";
  return isAnswered(text) ? "in_progress" : "new";
}

// When a resolved row was fixed, read from texts such as "Solucionado 2/12, 9:14 h" or "Solucionado 9:06"
// (Montevideo time). Never earlier than the report itself; the report time when the text says nothing.
export function parseFixTime(status: string, reportedAt: number): number {
  const dateMatch: RegExpMatchArray | null = status.match(/(\d{1,2})\/(\d{1,2})/);
  const timeMatch: RegExpMatchArray | null = status.match(/(\d{1,2}):(\d{2})/);
  if (!dateMatch && !timeMatch) return reportedAt;
  const local: Date = new Date(reportedAt + MONTEVIDEO_OFFSET_MILLISECONDS);
  const month: number = dateMatch ? Number(dateMatch[2]) - 1 : local.getUTCMonth();
  const day: number = dateMatch ? Number(dateMatch[1]) : local.getUTCDate();
  let fixedAt: number =
    Date.UTC(local.getUTCFullYear(), month, day, timeMatch ? Number(timeMatch[1]) : 0, timeMatch ? Number(timeMatch[2]) : 0) - MONTEVIDEO_OFFSET_MILLISECONDS;
  // A bare time earlier than the report means the next morning.
  if (!dateMatch && fixedAt < reportedAt) fixedAt += DAY_MILLISECONDS;
  return Math.max(fixedAt, reportedAt);
}

// Keeps the newest decision for every report out of two copies (this browser's and the shared one).
export function mergeMarks(first: TrafficLightMarks, second: TrafficLightMarks): TrafficLightMarks {
  const merged: TrafficLightMarks = { ...first };
  Object.entries(second).forEach(([key, mark]: [string, TrafficLightMark]) => {
    if (!merged[key] || mark.at >= merged[key].at) merged[key] = mark;
  });
  return merged;
}
