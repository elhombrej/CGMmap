// "Para publicar" tab of the travel-times drawer (TravelTimesDrawer.tsx renders it).
// It shows, for each Acyclica route of the chosen shift, the minutes ready to
// publish on its sign: the same value the workbook gives in column X of
// "Presentacion", including "No publicar" when the estimate is above the sign's
// maximum. The "Mañana" / "Tarde" switch picks the shift (src/travelTimes/shifts.ts):
// the 7 morning points, 6:15 to 10:00 and reported from 7:00, or the 14 evening
// VMS signs, 15:45 to 20:30 and reported from 16:30. It starts on the morning
// before noon and on the evening after.
//
// The list is calculated on its own every time this tab comes into sight (src/useWhenShown.ts). Until the
// operator picks a day or a shift, both follow the clock.
//
// How it works: "Calcular" loads one day of Acyclica times (one ?src=tt call,
// the same source as the "Tabla Acyclica" tab, with the routes of both shifts),
// loads the history in use (src/travelTimes/publishReferenceStore.ts: the last one
// saved in "Configuración", or the one published with the map), and runs calculateTravelTimes from
// src/travelTimes/publishCalculator.ts for every route of the shift. Switching
// the shift afterwards recalculates from the same loaded day. "Copiar reporte"
// copies the shift's rows from its report start to its end in the layout of the
// workbook's "Reporte Final" sheet, ready to paste into Excel.


import { useMemo, useRef, useState, type ReactElement } from "react";
import type { TravelTimeColumn, TravelTimeTable } from "../../shared/types";
import { Icon } from "../icons";
import { formatClockTime } from "../format";
import { fetchApiText, friendlyLoadError } from "../api";
import { useWhenShown } from "../useWhenShown";
import { currentMontevideoSlot, montevideoToday, SLOT_MINUTES } from "../travelTimes/timeWindow";
import {
  calculateTravelTimes,
  millisecondsToDayFraction,
  SECONDS_PER_DAY,
  START_MARKER,
  type PublishedValue,
  type PublishReference,
  type PublishRoute,
  type TravelTimeRow,
} from "../travelTimes/publishCalculator";
import { loadHistoryInUse, type HistoryInUse } from "../travelTimes/publishReferenceStore";
import { copyTableForExcel, type ExcelCell } from "../travelTimes/excelClipboard";
import { currentShiftName, routeLabel, SHIFT_NAMES, SHIFTS, type ShiftName } from "../travelTimes/shifts";

interface PublishListProps {
  // Whether the drawer is open on this tab.
  isShown: boolean;
  userName: string;
  onNotify: (message: string, isOk: boolean) => void;
}

// One route after the calculation: its rows for every slot of its shift.
interface RouteResult {
  route: PublishRoute;
  rows: TravelTimeRow[];
  error?: string;
}

interface PublishResult {
  day: string;
  shift: ShiftName;
  weekday: string;
  generatedAt: number;
  shiftSlots: string[];
  // The slot the list at the top shows: the next quarter hour today, the last slot of the shift on past days.
  focusSlotIndex: number;
  routeResults: RouteResult[];
}

// What the last calculation loaded; the list is recalculated from it when the shift changes.
interface LoadedDay {
  day: string;
  reference: PublishReference;
  table: TravelTimeTable;
}

interface LoadStatus {
  message: string;
  isError: boolean;
}

// Spanish weekday names exactly as the workbook's pivots use them (index 0 is Sunday).
const WEEKDAY_NAMES: string[] = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

// "16:30" -> slot number of the day (66), matching the index of the Acyclica table's values.
function slotNumberFromLabel(label: string): number {
  const [hours, minutes] = label.split(":").map(Number);
  return (hours * 60 + minutes) / SLOT_MINUTES;
}

function weekdayOfDay(day: string): string {
  return WEEKDAY_NAMES[new Date(day + "T12:00:00Z").getUTCDay()];
}

// Day fraction -> "22:31" (minutes:seconds), the way Acyclica shows travel times.
// A duration as "m:ss" ("16:09"), the same as the Acyclica table, on the screen.
// Acyclica gives whole seconds, so nothing is lost; the estimate is rounded to the nearest second.
function formatDayFraction(dayFraction: number | null): string {
  if (dayFraction === null) return "";
  const totalSeconds: number = Math.round(dayFraction * SECONDS_PER_DAY);
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

// How Excel shows the durations of "Copiar reporte" in both shifts: "16:09", as the workbook does. The brackets keep
// the minutes counting past an hour ("62:30").
const REPORT_DURATION_FORMAT: string = "[mm]:ss";

// The same duration as "h:mm:ss" ("0:16:09") for "Copiar reporte": the only way of writing it that Excel reads as
// minutes and seconds ("16:09" would be 16 hours). REPORT_DURATION_FORMAT gives it its look.
function formatDurationForReport(dayFraction: number | null): string {
  if (dayFraction === null) return "";
  const totalSeconds: number = Math.round(dayFraction * SECONDS_PER_DAY);
  const hours: number = Math.floor(totalSeconds / 3600);
  const minutes: number = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

function formatPublished(value: PublishedValue): string {
  if (value === null || value === "") return "—";
  return String(value);
}

function isBlockedValue(value: PublishedValue): boolean {
  return typeof value === "string" && value !== "" && value !== START_MARKER;
}

// Picks the slot the operator is about to publish: today it is the quarter hour after the current one
// (its estimate uses the Acyclica time of the current one), clamped to the shift; past days show the last slot.
function chooseFocusSlotIndex(day: string, shiftSlots: string[]): number {
  if (day !== montevideoToday()) return shiftSlots.length - 1;
  const nextSlotNumber: number = currentMontevideoSlot() + 1;
  const index: number = shiftSlots.findIndex((slot: string) => slotNumberFromLabel(slot) === nextSlotNumber);
  if (index >= 0) return index;
  return nextSlotNumber < slotNumberFromLabel(shiftSlots[0]) ? 0 : shiftSlots.length - 1;
}

// Runs the calculator for every route of one shift of the reference with one day of Acyclica values.
// Slots of today that have not started yet are left empty, so they never use partial future data.
function calculateAllRoutes(reference: PublishReference, table: TravelTimeTable, day: string, shift: ShiftName): PublishResult {
  const weekday: string = weekdayOfDay(day);
  const lastStartedSlot: number = day === montevideoToday() ? currentMontevideoSlot() : Number.POSITIVE_INFINITY;
  const shiftRoutes: PublishRoute[] = reference.routes.filter((route: PublishRoute) => route.shift === shift);
  const routeResults: RouteResult[] = shiftRoutes.map((route: PublishRoute) => {
    const shiftSlots: string[] = reference.shiftSlots[route.shift] ?? [];
    const column: TravelTimeColumn | undefined = table.columns.find((candidate: TravelTimeColumn) => candidate.code.toLowerCase() === route.routeCode);
    const actualTimesBySlot: Record<string, number | null> = {};
    shiftSlots.forEach((slot: string) => {
      const slotNumber: number = slotNumberFromLabel(slot);
      actualTimesBySlot[slot] = slotNumber <= lastStartedSlot ? millisecondsToDayFraction(column?.values[slotNumber]) : null;
    });
    const rows: TravelTimeRow[] = calculateTravelTimes({ vms: route.vms, shiftSlots, weekday, actualTimesBySlot }, reference.summary, route, reference.errorMessage);
    return { route, rows, error: column ? column.error : "sin datos de Acyclica" };
  });
  const shiftSlots: string[] = reference.shiftSlots[shift] ?? [];
  return { day, shift, weekday, generatedAt: table.generatedAt, shiftSlots, focusSlotIndex: chooseFocusSlotIndex(day, shiftSlots), routeResults };
}

// The family of a route, from the reference ("Ruta 2", "Av. Italia"). When one sign of a family cannot be
// published, the operator holds the whole family, so the list marks every route of it (see `blockedFamilies`).
function routeFamily(route: PublishRoute): string {
  return route.family;
}

// The routes in their order, each with its signs: [["Ruta 2", [2.1a, 2.1b, …]], ["Ruta 4", […]], …].
function groupByFamily(routeResults: RouteResult[]): Array<[string, RouteResult[]]> {
  const groups: Map<string, RouteResult[]> = new Map();
  routeResults.forEach((routeResult: RouteResult) => {
    const family: string = routeFamily(routeResult.route);
    groups.set(family, [...(groups.get(family) ?? []), routeResult]);
  });
  return [...groups.entries()];
}

// Short sign name: "VMS 6.3 Total - Cerro-Palacio Legislativo - Salida" -> "Cerro-Palacio Legislativo - Salida",
// "ORET Av. Italia: French > B. y Ordoñez" -> "French > B. y Ordoñez", "ORET: Total - Av Italia - Entrada" ->
// "Total - Av Italia - Entrada".
function shortVmsName(vmsName: string): string {
  return vmsName
    .replace(/^VMS\s+\S+\s+(Total|Parcial)\s+-\s+/i, "")
    .replace(/^\d+\.\d+[ab]?\s+/i, "")
    .replace(/^ORET\s+[^:]+:\s*/i, "")
    .replace(/^ORET:\s*/i, "")
    .trim();
}

export function PublishList({ isShown, userName, onNotify }: PublishListProps): ReactElement {
  const [day, setDay] = useState<string>(() => montevideoToday());
  const [loaded, setLoaded] = useState<LoadedDay | null>(null);
  const [status, setStatus] = useState<LoadStatus>({ message: "", isError: false });
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [shiftName, setShiftName] = useState<ShiftName>(() => currentShiftName());
  // Past days never change, so their Acyclica tables are kept for the session.
  const pastDayTablesReference = useRef<Map<string, TravelTimeTable>>(new Map());
  // What the operator chose by hand, which opening the tab must not override.
  const hasPickedDayReference = useRef<boolean>(false);
  const hasPickedShiftReference = useRef<boolean>(false);
  const today: string = montevideoToday();

  // The list and grid below: recalculated when the day is loaded or the shift is switched.
  const result: PublishResult | null = useMemo(
    () => (loaded ? calculateAllRoutes(loaded.reference, loaded.table, loaded.day, shiftName) : null),
    [loaded, shiftName],
  );

  // Loads `requestedDay` and shows it for `requestedShift`. Called by the form and when the tab comes into sight.
  const calculate = async (requestedDay: string = day, requestedShift: ShiftName = shiftName): Promise<void> => {
    if (!requestedDay || requestedDay > today) return setStatus({ message: "Elegí hoy o un día anterior.", isError: true });
    setIsLoading(true);
    setStatus({ message: "Cargando Acyclica y el histórico…", isError: false });
    try {
      const rememberedTable: TravelTimeTable | undefined = pastDayTablesReference.current.get(requestedDay);
      const [historyInUse, table]: [HistoryInUse, TravelTimeTable] = await Promise.all([
        loadHistoryInUse(),
        rememberedTable ?? fetchApiText("tt", { day: requestedDay }).then((text: string) => JSON.parse(text) as TravelTimeTable),
      ]);
      const reference: PublishReference = historyInUse.reference;
      if (requestedDay < today) pastDayTablesReference.current.set(requestedDay, table);
      const calculated: PublishResult = calculateAllRoutes(reference, table, requestedDay, requestedShift);
      setLoaded({ day: requestedDay, reference, table });
      const blockedCount: number = calculated.routeResults.filter((routeResult: RouteResult) => isBlockedValue(routeResult.rows[calculated.focusSlotIndex]?.published ?? null)).length;
      setStatus({
        message: `${calculated.weekday} · datos de Acyclica de ${formatClockTime(table.generatedAt)} · histórico al ${reference.historyThrough}` + (historyInUse.isUnconfirmed ? " (no se pudo consultar si hay uno más nuevo)" : "") + (blockedCount ? ` · ${blockedCount} sin publicar` : ""),
        isError: false,
      });
    } catch (error) {
      setStatus({ message: "No se pudo calcular: " + friendlyLoadError(error instanceof Error ? error.message : String(error)).replace(/^no se pudo actualizar; /, ""), isError: true });
    } finally {
      setIsLoading(false);
    }
  };

  // Coming into sight calculates right away, moving an untouched day and shift to the current ones first.
  useWhenShown(isShown, () => {
    if (isLoading) return;
    const requestedDay: string = hasPickedDayReference.current ? day : today;
    const requestedShift: ShiftName = hasPickedShiftReference.current ? shiftName : currentShiftName();
    setDay(requestedDay);
    setShiftName(requestedShift);
    void calculate(requestedDay, requestedShift);
  });

  // Rows in the layout of the workbook's "Reporte Final": one block per VMS, from the shift's report start
  // (7:00 or 16:30; the workbook's evening report copies X9:X25) to the end of the shift.
  const copyReport = async (): Promise<void> => {
    if (!result) return onNotify("Primero tocá Calcular", false);
    // Day only, as dd/mm/yyyy, sent as text so Excel keeps the Spanish order instead of reading it as a US date.
    const reportDate: string = result.day.split("-").reverse().join("/");
    // Values only, no title row: the operator pastes under the titles already in the sheet
    // (Operador, VMS, Turno, Fecha, Dia Semana, Hora, Tiempo Acyclica, Tiempo Estimado, Tiempo Publicado).
    const rows: ExcelCell[][] = [];
    result.routeResults.forEach((routeResult: RouteResult) => {
      const firstIndex: number = Math.max(0, routeResult.rows.findIndex((row: TravelTimeRow) => row.slot === SHIFTS[result.shift].firstReportSlot));
      routeResult.rows.slice(firstIndex).forEach((row: TravelTimeRow) => {
        rows.push([
          { text: userName },
          { text: routeResult.route.vms },
          { text: routeResult.route.shift },
          { text: reportDate, isText: true },
          { text: result.weekday },
          { text: row.slot, isText: true },
          { text: formatDurationForReport(row.actual), numberFormat: REPORT_DURATION_FORMAT, alignment: "right" },
          { text: typeof row.estimate === "number" ? formatDurationForReport(row.estimate) : "", numberFormat: REPORT_DURATION_FORMAT, alignment: "right" },
          { text: row.published === null ? "" : String(row.published), alignment: "right" },
        ]);
      });
    });
    const isCopied: boolean = await copyTableForExcel(rows);
    onNotify(isCopied ? `Reporte copiado (${rows.length} filas)` : "No se pudo copiar", isCopied);
  };

  const focusSlot: string | undefined = result?.shiftSlots[result.focusSlotIndex];

  // Families with at least one "No publicar" in the focused slot; every route of them gets the red mark.
  const blockedFamilies: Set<string> = useMemo(() => {
    const families: Set<string> = new Set();
    result?.routeResults.forEach((routeResult: RouteResult) => {
      if (isBlockedValue(routeResult.rows[result.focusSlotIndex]?.published ?? null)) families.add(routeFamily(routeResult.route));
    });
    return families;
  }, [result]);

  return (
    <>
      <div className="travel-head">
        <form
          className="travel-controls"
          onSubmit={(submitEvent) => {
            submitEvent.preventDefault();
            void calculate();
          }}
        >
          <div className="control">
            <span className="field-label">Turno</span>
            <div className="segmented" role="group" aria-label="Turno a calcular">
              {SHIFT_NAMES.map((name: ShiftName) => (
                <button key={name} type="button" className={shiftName === name ? "is-on" : ""} aria-pressed={shiftName === name} onClick={() => {
                  hasPickedShiftReference.current = true;
                  setShiftName(name);
                }}>
                  {SHIFTS[name].label}
                </button>
              ))}
            </div>
          </div>
          <div className="control">
            <span className="field-label">Día</span>
            <input className="text-input" type="date" value={day} max={today} onChange={(changeEvent) => {
              hasPickedDayReference.current = true;
              setDay(changeEvent.target.value);
            }} aria-label="Día a calcular" />
          </div>
          <span className="grow" />
          <button type="submit" className="button primary with-brackets" disabled={isLoading}>
            <Icon name="search" size={14} /> {isLoading ? "Calculando…" : "Calcular"} <span className="arrow">→</span>
          </button>
          <button type="button" className="button" onClick={() => void copyReport()} disabled={!result}>
            <Icon name="copy" size={14} /> Copiar reporte
          </button>
        </form>
        <div className={`status-line ${status.isError ? "is-error" : status.message && !isLoading ? "is-ok" : ""}`}>
          {status.message || "Tocá Calcular para ver los tiempos listos para publicar."}
        </div>
      </div>
      <div className="travel-scroll">
        {result && focusSlot && (
          <>
            <section className="publish-section">
              <div className="eyebrow">
                {result.day === today ? "Para publicar a las" : "Último del turno,"} {focusSlot}
              </div>
              {/* One column per family (evening: Ruta 2, 4, 5 and 6; morning: Ruta 1, Av. Italia and Rambla), each
                  with its signs read top to bottom: the sign code on the left, the minutes to publish on the right,
                  the name and the Acyclica time small below. Side by side; one under the other on a phone (theme.css). */}
              <div className="publish-routes">
                {groupByFamily(result.routeResults).map(([family, familyResults]: [string, RouteResult[]]) => (
                  <section key={family} className={`publish-route ${blockedFamilies.has(family) ? "is-family-blocked" : ""}`}>
                    <h3 className="publish-route-title">
                      {family}
                      {blockedFamilies.has(family) && <span className="publish-route-flag">No publicar</span>}
                    </h3>
                    <table className="publish-list">
                      <tbody>
                        {familyResults.map((routeResult: RouteResult) => {
                          const focusRow: TravelTimeRow | undefined = routeResult.rows[result.focusSlotIndex];
                          const previousRow: TravelTimeRow | undefined = routeResult.rows[result.focusSlotIndex - 1];
                          const published: PublishedValue = focusRow?.published ?? null;
                          return (
                            <tr
                              key={routeResult.route.routeCode}
                              className={`publish-item ${isBlockedValue(published) ? "is-blocked" : ""} ${published === null || published === "" ? "is-missing" : ""}`}>
                              <td className="publish-code">
                                {routeLabel(routeResult.route.routeCode)}
                                <span className="publish-name">{shortVmsName(routeResult.route.vms)}</span>
                                <span className="publish-meta">
                                  {previousRow?.actual != null ? `Acyclica ${formatDayFraction(previousRow.actual)}` : "Sin dato de Acyclica"}
                                  {` · ${routeResult.route.minimumMinutes}–${routeResult.route.maximumMinutes} min`}
                                  {routeResult.route.hasDerivedVariation ? " · variación estimada del promedio" : ""}
                                </span>
                              </td>
                              <td className="publish-value">
                                {typeof published === "number" ? (
                                  <>
                                    {published}
                                    <span className="publish-unit">min</span>
                                  </>
                                ) : (
                                  formatPublished(published)
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </section>
                ))}
              </div>
            </section>
            <table className="travel-table publish-table">
              <thead>
                <tr>
                  <th>Hora</th>
                  {result.routeResults.map((routeResult: RouteResult) => (
                    <th key={routeResult.route.routeCode} title={routeResult.route.vms}>
                      <b>{routeLabel(routeResult.route.routeCode)}</b>
                      {shortVmsName(routeResult.route.vms)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.shiftSlots.map((slot: string, slotIndex: number) => (
                  <tr key={slot} className={slotIndex === result.focusSlotIndex ? "is-latest" : ""}>
                    <td>{slot}</td>
                    {result.routeResults.map((routeResult: RouteResult) => {
                      const published: PublishedValue = routeResult.rows[slotIndex]?.published ?? null;
                      return (
                        <td key={routeResult.route.routeCode} className={isBlockedValue(published) ? "is-blocked" : published === null || published === "" ? "is-empty" : ""}>
                          {formatPublished(published)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </>
  );
}
