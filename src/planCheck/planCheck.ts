// Finds which signal plan each checked corner was running at 08:00 or 17:00 today and compares it with the
// expected one (expectedPlans.ts). The history comes from Omnia's "Status Report" (GetRoadsideUnits), read
// through the CGM Conector extension (src/connector/extensionConnector.ts), one request per controller and page.
// Omnia only records changes, so the plan running at an hour is the last one reported before it.
// src/components/PlanCheckDrawer.tsx calls `checkPlans` and shows the rows it returns.

import { connectorFetchText } from "../connector/extensionConnector";
import { OMNIA_LOGIN_MESSAGE } from "../controllers/useControllerStatus";
import type { CheckedCorner, PlanShift } from "./expectedPlans";

export const STATUS_REPORT_URL: string = "http://10.210.0.107/Omnia/WebDesktopApp/StatusReport.aspx/GetRoadsideUnits";
const ROWS_PER_PAGE: number = 25;
// Omnia answers newest first, so a busy day can push the wanted moment past the first page, and a controller that
// keeps restarting needs
// several pages; this many are read at most.
const MAXIMUM_PAGES: number = 8;
// How far back the history is asked for, so a plan that started days before is still found.
const HISTORY_DAYS: number = 3;
// Controllers asked at the same time, kept low so Omnia is not flooded.
const SIMULTANEOUS_REQUESTS: number = 4;
// Shown as the executed plan when the controller reported no plan at that time.
export const NO_PLAN_TEXT: string = "Sin Info";

// The hour each shift is checked at, in Montevideo time.
export const SHIFT_CHECK_TIMES: Record<PlanShift, { label: string; time: string }> = {
  morning: { label: "Mañana", time: "08:00" },
  evening: { label: "Tarde", time: "17:00" },
};

// One history entry as Omnia sends it (only the fields read here).
export interface RoadsideUnitEntry {
  ExternalCode: string;
  StatusTime: string;
  RoadsideUnitStatusDescription: string;
  RoadsideUnitPlanName: string;
}

// The result for one corner. "error" means it could not be checked, so it is neither right nor wrong.
export interface PlanCheckRow {
  corner: CheckedCorner;
  outcome: "match" | "mismatch" | "error";
  executedPlan: string;
  // When the executed plan was reported (milliseconds since 1970); null when there is none.
  reportedAt: number | null;
  // Set when the plan was concluded from the reports around the checked hour instead of read directly.
  note: string;
  errorMessage: string;
}

// The moment checked: the shift's hour of `day` ("2026-12-24"). Uruguay is UTC-3 all year. The whole minute counts,
// because Omnia reports a plan that starts on the hour a few seconds after it.
export function checkMoment(day: string, shift: PlanShift): number {
  return Date.parse(`${day}T${SHIFT_CHECK_TIMES[shift].time}:59-03:00`);
}

// Reads the .NET date "\/Date(1798135211000)\/" (already unescaped by JSON.parse).
export function parseOmniaDate(text: string): number {
  return Number(/\d+/.exec(text)?.[0]);
}

// "FELDTAEE02 - prueba" counts as plan FELDTAEE02.
function planCodeOf(planName: string): string {
  return planName.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
}

// "12/21/2026 0:0:0", the date format of Omnia's "sFrom", `HISTORY_DAYS` before the checked day.
export function historyStartText(day: string): string {
  const start: Date = new Date(Date.parse(`${day}T00:00:00Z`) - HISTORY_DAYS * 86400000);
  return `${String(start.getUTCMonth() + 1).padStart(2, "0")}/${String(start.getUTCDate()).padStart(2, "0")}/${start.getUTCFullYear()} 0:0:0`;
}

// The request body of Omnia's "Status Report". Unlike Omnia's own page it filters by controller only: with the page's
// area list added, Omnia answered 0 records for these controllers. Also used by planDiagnostics.ts, which varies it.
export function buildHistoryBody(spot: number, fromText: string | null, pageNumber: number): Record<string, unknown> {
  return {
    Direction: "",
    MaximumRows: ROWS_PER_PAGE,
    PageNumber: pageNumber,
    SortField: "",
    filters: null,
    sArea: `ControllerID = ${spot}`,
    sFrom: fromText,
    sTo: null,
  };
}

// Asks Omnia for one page of a controller's history, newest entry first.
async function fetchHistoryPage(spot: number, day: string, pageNumber: number): Promise<RoadsideUnitEntry[]> {
  const body: string = JSON.stringify(buildHistoryBody(spot, historyStartText(day), pageNumber));
  const text: string = await connectorFetchText(STATUS_REPORT_URL, { method: "POST", body, contentType: "application/json; charset=utf-8" });
  const answer: { d?: { lstRoadsideUnits?: RoadsideUnitEntry[] } } = JSON.parse(text);
  const entries: RoadsideUnitEntry[] | undefined = answer.d?.lstRoadsideUnits;
  if (!Array.isArray(entries)) throw new Error("Omnia respondió sin datos");
  return entries;
}

// A date and time as the operators read them, "24/12 08:00".
export function formatMontevideoDateTime(milliseconds: number): string {
  return new Date(milliseconds).toLocaleString("es-UY", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "America/Montevideo" });
}

// What the history says about one moment.
interface RunningPlan {
  entry: RoadsideUnitEntry;
  note: string;
}

// True when the entry names a plan; "Sin Info" entries (communication lost) do not.
function hasPlan(entry: RoadsideUnitEntry): boolean {
  return entry.RoadsideUnitPlanName.trim() !== "";
}

// Picks the plan running at `moment` from entries sorted oldest first: the last report at or before it. When that
// report is a communication drop without a plan, the plan is concluded only if the last one before the drop and the
// first one after the moment are the same; otherwise the drop itself is returned and shows as "Sin Info".
function pickRunningPlan(entries: RoadsideUnitEntry[], moment: number): RunningPlan | null {
  const earlierEntries: RoadsideUnitEntry[] = entries.filter((entry: RoadsideUnitEntry) => parseOmniaDate(entry.StatusTime) <= moment);
  const lastEntry: RoadsideUnitEntry | undefined = earlierEntries[earlierEntries.length - 1];
  if (!lastEntry) return null;
  if (hasPlan(lastEntry)) return { entry: lastEntry, note: "" };
  const planBefore: RoadsideUnitEntry | undefined = [...earlierEntries].reverse().find(hasPlan);
  const planAfter: RoadsideUnitEntry | undefined = entries.find((entry: RoadsideUnitEntry) => parseOmniaDate(entry.StatusTime) > moment && hasPlan(entry));
  if (planBefore && planAfter && planCodeOf(planBefore.RoadsideUnitPlanName) === planCodeOf(planAfter.RoadsideUnitPlanName)) {
    return { entry: planBefore, note: "sin comunicación a esa hora; mismo plan antes y después" };
  }
  return { entry: lastEntry, note: "" };
}

// Reads pages, newest first, until they reach a plan reported at or before `moment`. When none does it throws,
// saying what Omnia did send, so the table shows whether the answer was empty or only too recent.
async function findPlanRunningAt(spot: number, day: string, moment: number): Promise<RunningPlan> {
  const receivedEntries: RoadsideUnitEntry[] = [];
  for (let pageNumber: number = 0; pageNumber < MAXIMUM_PAGES; pageNumber += 1) {
    const entries: RoadsideUnitEntry[] = await fetchHistoryPage(spot, day, pageNumber);
    // Guards against Omnia answering for another controller, if its ControllerID and number ever differ.
    const otherEntry: RoadsideUnitEntry | undefined = entries.find((entry: RoadsideUnitEntry) => Number.parseInt(entry.ExternalCode, 10) !== spot);
    if (otherEntry) throw new Error(`Omnia devolvió el controlador ${otherEntry.ExternalCode.trim()}`);
    receivedEntries.push(...entries);
    const reachedFarEnough: boolean = entries.some((entry: RoadsideUnitEntry) => parseOmniaDate(entry.StatusTime) <= moment && hasPlan(entry));
    if (reachedFarEnough || entries.length < ROWS_PER_PAGE) break;
  }
  const sortedEntries: RoadsideUnitEntry[] = [...receivedEntries].sort((first: RoadsideUnitEntry, second: RoadsideUnitEntry) => parseOmniaDate(first.StatusTime) - parseOmniaDate(second.StatusTime));
  const runningPlan: RunningPlan | null = pickRunningPlan(sortedEntries, moment);
  if (runningPlan) return runningPlan;
  if (!sortedEntries.length) throw new Error("Omnia devolvió 0 registros");
  throw new Error(`${sortedEntries.length} registros, todos posteriores (el más viejo: ${formatMontevideoDateTime(parseOmniaDate(sortedEntries[0].StatusTime))})`);
}

// Turns a failed request into the text shown in the table.
function describeFailure(error: unknown): string {
  const message: string = error instanceof Error ? error.message : String(error);
  // Without a session Omnia answers 401, or sends its sign-in page (not JSON).
  if (/HTTP 40[13]\b/.test(message) || error instanceof SyntaxError) return OMNIA_LOGIN_MESSAGE;
  return message;
}

// Checks one corner. Never throws: a failure becomes an "error" row so the other corners still show.
async function checkCorner(corner: CheckedCorner, day: string, shift: PlanShift): Promise<PlanCheckRow> {
  try {
    const { entry, note }: RunningPlan = await findPlanRunningAt(corner.spot, day, checkMoment(day, shift));
    const executedPlan: string = entry.RoadsideUnitPlanName.trim() || NO_PLAN_TEXT;
    const isExpected: boolean = corner.plans[shift].acceptedCodes.includes(planCodeOf(executedPlan));
    return { corner, outcome: isExpected ? "match" : "mismatch", executedPlan, reportedAt: parseOmniaDate(entry.StatusTime), note, errorMessage: "" };
  } catch (error) {
    return { corner, outcome: "error", executedPlan: "", reportedAt: null, note: "", errorMessage: describeFailure(error) };
  }
}

// Checks the given corners, a few at a time, and returns their rows in the same order. `onProgress` is told how
// many are done, for the drawer's status line.
export async function checkPlans(corners: CheckedCorner[], day: string, shift: PlanShift, onProgress: (doneCount: number) => void): Promise<PlanCheckRow[]> {
  const rows: PlanCheckRow[] = new Array<PlanCheckRow>(corners.length);
  let nextIndex: number = 0;
  let doneCount: number = 0;
  // Each worker takes the next corner that nobody has taken until none is left.
  const runWorker = async (): Promise<void> => {
    while (nextIndex < corners.length) {
      const index: number = nextIndex;
      nextIndex += 1;
      rows[index] = await checkCorner(corners[index], day, shift);
      doneCount += 1;
      onProgress(doneCount);
    }
  };
  await Promise.all(Array.from({ length: SIMULTANEOUS_REQUESTS }, runWorker));
  return rows;
}
