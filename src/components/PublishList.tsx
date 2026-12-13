// "Para publicar" tab of the travel-times drawer (TravelTimesDrawer.tsx renders it).
// It shows, for each Acyclica route of the chosen shift, the minutes ready to
// publish on its sign: the same value the workbook gives in column X of
// "Presentacion", including "No publicar" when the estimate is above the sign's
// maximum. The "Mañana" / "Tarde" switch picks the shift (src/travelTimes/shifts.ts):
// the 7 morning points, 6:15 to 10:00 and reported from 7:00, or the 14 evening
// VMS signs, 15:45 to 20:30 and reported from 16:30. It starts on the morning
// before noon and on the evening after.
//
// How it works: "Calcular" loads one day of Acyclica times (one ?src=tt call,
// the same source as the "Tabla Acyclica" tab, with the routes of both shifts),
// loads the historic summary (src/travelTimes/publishReference.json, built from
// the workbook), and runs calculateTravelTimes from
// src/travelTimes/publishCalculator.ts for every route of the shift. Switching
// the shift afterwards recalculates from the same loaded day. "Copiar reporte"
// copies the shift's rows from its report start to its end in the layout of the
// workbook's "Reporte Final" sheet, ready to paste into Excel.
//
// The "Comparar con lo pegado" box takes the same Acyclica copy the operator
// pastes into the workbook (parsed by src/travelTimes/acyclicaPaste.ts). It
// shows, route by route, how far the pasted times are from the app's own
// Acyclica values, flags a column that looks like another route or one row
// late, and can switch the calculation to use the pasted times instead.

import { useMemo, useRef, useState, type ReactElement } from "react";
import type { TravelTimeColumn, TravelTimeTable } from "../../shared/types";
import { Icon } from "../icons";
import { formatClockTime } from "../format";
import { fetchApiText } from "../api";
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
import { copyTableForExcel, type ExcelCell } from "../travelTimes/excelClipboard";
import { currentShiftName, routeLabel, SHIFT_NAMES, SHIFTS, type ShiftName } from "../travelTimes/shifts";
import { comparePastedWithApp, parsePastedAcyclica, type PastedAcyclica, type RouteComparison } from "../travelTimes/acyclicaPaste";

interface PublishListProps {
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

// What "Calcular" loaded; the list is recalculated from it when the pasted times change.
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

// The summary is about 100 KB, so it is loaded the first time "Calcular" is pressed instead of with the page.
let referencePromise: Promise<PublishReference> | null = null;
function loadPublishReference(): Promise<PublishReference> {
  referencePromise ??= import("../travelTimes/publishReference.json").then((module) => module.default as unknown as PublishReference);
  return referencePromise;
}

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

// The same duration as "h:mm:ss" ("0:16:09") for "Copiar reporte", the way the report sheet writes it.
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

// Slot number (0-95) -> "16:30", the label format of the workbook's slots and of the paste parser.
function slotLabelFromNumber(slotNumber: number): string {
  const minutes: number = slotNumber * SLOT_MINUTES;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

// Every slot label of a day, in order; comparePastedWithApp uses it to step one slot back.
const ALL_DAY_SLOTS: string[] = Array.from({ length: (24 * 60) / SLOT_MINUTES }, (_unused: unknown, slotNumber: number) => slotLabelFromNumber(slotNumber));

// The app's Acyclica table in the paste parser's layout: routeCode -> slot label -> seconds.
function appSecondsByRoute(table: TravelTimeTable): Record<string, Record<string, number | null>> {
  const secondsByRoute: Record<string, Record<string, number | null>> = {};
  table.columns.forEach((column: TravelTimeColumn) => {
    const secondsBySlot: Record<string, number | null> = {};
    ALL_DAY_SLOTS.forEach((slot: string, slotNumber: number) => {
      const milliseconds: number | null | undefined = column.values[slotNumber];
      secondsBySlot[slot] = typeof milliseconds === "number" ? Math.round(milliseconds / 1000) : null;
    });
    secondsByRoute[column.code.toLowerCase()] = secondsBySlot;
  });
  return secondsByRoute;
}

// Seconds -> "9:55".
function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// Runs the calculator for every route of one shift of the reference with one day of Acyclica values.
// Slots of today that have not started yet are left empty, so they never use partial future data.
// When pasted times are given, routes found in the paste use them instead of the app's values,
// exactly as the workbook would with that paste (slots the paste does not reach stay empty).
function calculateAllRoutes(reference: PublishReference, table: TravelTimeTable, day: string, shift: ShiftName, pasted: PastedAcyclica | null): PublishResult {
  const weekday: string = weekdayOfDay(day);
  const lastStartedSlot: number = day === montevideoToday() ? currentMontevideoSlot() : Number.POSITIVE_INFINITY;
  const shiftRoutes: PublishRoute[] = reference.routes.filter((route: PublishRoute) => route.shift === shift);
  const routeResults: RouteResult[] = shiftRoutes.map((route: PublishRoute) => {
    const shiftSlots: string[] = reference.shiftSlots[route.shift] ?? [];
    const column: TravelTimeColumn | undefined = table.columns.find((candidate: TravelTimeColumn) => candidate.code.toLowerCase() === route.routeCode);
    const pastedSecondsBySlot: Record<string, number | null> | undefined = pasted?.secondsByRoute[route.routeCode];
    const actualTimesBySlot: Record<string, number | null> = {};
    shiftSlots.forEach((slot: string) => {
      if (pastedSecondsBySlot) {
        const pastedSeconds: number | null | undefined = pastedSecondsBySlot[slot];
        actualTimesBySlot[slot] = typeof pastedSeconds === "number" ? pastedSeconds / SECONDS_PER_DAY : null;
        return;
      }
      const slotNumber: number = slotNumberFromLabel(slot);
      actualTimesBySlot[slot] = slotNumber <= lastStartedSlot ? millisecondsToDayFraction(column?.values[slotNumber]) : null;
    });
    const rows: TravelTimeRow[] = calculateTravelTimes({ vms: route.vms, shiftSlots, weekday, actualTimesBySlot }, reference.summary, route, reference.errorMessage);
    return { route, rows, error: pastedSecondsBySlot ? undefined : column ? column.error : "sin datos de Acyclica" };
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

export function PublishList({ userName, onNotify }: PublishListProps): ReactElement {
  const [day, setDay] = useState<string>(() => montevideoToday());
  const [loaded, setLoaded] = useState<LoadedDay | null>(null);
  const [status, setStatus] = useState<LoadStatus>({ message: "", isError: false });
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>("");
  const [isUsingPaste, setIsUsingPaste] = useState<boolean>(false);
  const [shiftName, setShiftName] = useState<ShiftName>(() => currentShiftName());
  // Past days never change, so their Acyclica tables are kept for the session.
  const pastDayTablesReference = useRef<Map<string, TravelTimeTable>>(new Map());
  const today: string = montevideoToday();

  // The pasted Acyclica copy, read with the chosen shift's slots (rows go to slots in order) and column order.
  const pasted: PastedAcyclica | null = useMemo(() => {
    if (!loaded || !pasteText.trim()) return null;
    const shiftSlots: string[] = loaded.reference.shiftSlots[shiftName] ?? [];
    return parsePastedAcyclica(pasteText, shiftSlots, SHIFTS[shiftName].pasteRouteOrder);
  }, [loaded, pasteText, shiftName]);

  // How each pasted column compares with the app's own Acyclica values for the same day.
  const appSeconds: Record<string, Record<string, number | null>> = useMemo(() => (loaded ? appSecondsByRoute(loaded.table) : {}), [loaded]);
  const comparisons: RouteComparison[] = useMemo(() => (pasted ? comparePastedWithApp(pasted, appSeconds, ALL_DAY_SLOTS) : []), [pasted, appSeconds]);

  // The list and grid below: recalculated when the day is loaded, the shift is switched, or the paste is
  // switched on or changed.
  const result: PublishResult | null = useMemo(
    () => (loaded ? calculateAllRoutes(loaded.reference, loaded.table, loaded.day, shiftName, isUsingPaste ? pasted : null) : null),
    [loaded, pasted, isUsingPaste, shiftName],
  );

  const calculate = async (): Promise<void> => {
    if (!day || day > today) return setStatus({ message: "Elegí hoy o un día anterior.", isError: true });
    setIsLoading(true);
    setStatus({ message: "Cargando Acyclica y el histórico…", isError: false });
    try {
      const reference: PublishReference = await loadPublishReference();
      let table: TravelTimeTable | undefined = pastDayTablesReference.current.get(day);
      if (!table) {
        table = JSON.parse(await fetchApiText("tt", { day })) as TravelTimeTable;
        if (day < today) pastDayTablesReference.current.set(day, table);
      }
      const calculated: PublishResult = calculateAllRoutes(reference, table, day, shiftName, null);
      setLoaded({ day, reference, table });
      const blockedCount: number = calculated.routeResults.filter((routeResult: RouteResult) => isBlockedValue(routeResult.rows[calculated.focusSlotIndex]?.published ?? null)).length;
      setStatus({
        message: `${calculated.weekday} · datos de Acyclica de ${formatClockTime(table.generatedAt)} · histórico al ${reference.builtAt}` + (blockedCount ? ` · ${blockedCount} sin publicar` : ""),
        isError: false,
      });
    } catch (error) {
      setStatus({ message: "No se pudo calcular: " + (error instanceof Error ? error.message : String(error)), isError: true });
    } finally {
      setIsLoading(false);
    }
  };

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
          { text: formatDurationForReport(row.actual), isText: true, alignment: "right" },
          { text: typeof row.estimate === "number" ? formatDurationForReport(row.estimate) : "", isText: true, alignment: "right" },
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
                <button key={name} type="button" className={shiftName === name ? "is-on" : ""} aria-pressed={shiftName === name} onClick={() => setShiftName(name)}>
                  {SHIFTS[name].label}
                </button>
              ))}
            </div>
          </div>
          <div className="control">
            <span className="field-label">Día</span>
            <input className="text-input" type="date" value={day} max={today} onChange={(changeEvent) => setDay(changeEvent.target.value)} aria-label="Día a calcular" />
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
          {status.message || "Tocá Calcular para ver los tiempos listos para publicar. Es 1 consulta a Acyclica."}
        </div>
      </div>
      <div className="travel-scroll">
        <details className="paste-compare" open={pasteText !== "" || undefined}>
          <summary>Comparar con lo pegado de Acyclica</summary>
          <p className="paste-help">
            Pegá acá la misma tabla de Acyclica que pegás en el Excel (con o sin la fila de títulos y la columna Time). La primera fila es el primer cuarto de hora del turno ({SHIFTS[shiftName].label.toLowerCase()}: {loaded?.reference.shiftSlots[shiftName]?.[0] ?? ""}), como en el Excel.
          </p>
          <textarea
            className="paste-box"
            value={pasteText}
            onChange={(changeEvent) => setPasteText(changeEvent.target.value)}
            placeholder={shiftName === "Matutino" ? "Time\t1.1\t1.2 A\t…\n6:15\t6:40\t14:05\t…" : "Time\t2.1 A\t2.1 B\t…\n15:45\t9:55\t8:12\t…"}
            rows={4}
            spellCheck={false}
            aria-label="Tabla de Acyclica pegada"
          />
          {pasteText.trim() !== "" && !loaded && <div className="status-line">Tocá Calcular para comparar.</div>}
          {pasteText.trim() !== "" && loaded && !pasted && <div className="status-line is-error">No se reconocen tiempos en lo pegado.</div>}
          {pasted && loaded && (
            <>
              <div className="paste-summary">
                <span>
                  {pasted.routeCodes.length} rutas · {pasted.slots.length} filas ({pasted.slots[0]} a {pasted.slots[pasted.slots.length - 1]})
                  {pasted.firstRowTimeSlot && pasted.firstRowTimeSlot !== pasted.slots[0] ? ` · ojo: la primera fila dice ${pasted.firstRowTimeSlot}` : ""}
                </span>
                <label className="paste-toggle">
                  <input type="checkbox" checked={isUsingPaste} onChange={(changeEvent) => setIsUsingPaste(changeEvent.target.checked)} /> Calcular con lo pegado
                </label>
              </div>
              <table className="travel-table paste-table">
                <thead>
                  <tr>
                    <th>Ruta</th>
                    <th>Último pegado</th>
                    <th>App</th>
                    <th>Diferencia media</th>
                    <th>Nota</th>
                  </tr>
                </thead>
                <tbody>
                  {comparisons.map((comparison: RouteComparison) => {
                    const pastedValues: Record<string, number | null> = pasted.secondsByRoute[comparison.routeCode];
                    const lastSlot: string | undefined = [...pasted.slots].reverse().find((slot: string) => typeof pastedValues[slot] === "number");
                    const appValue: number | null | undefined = lastSlot ? appSeconds[comparison.routeCode]?.[lastSlot] : undefined;
                    const isFar: boolean = (comparison.averageDifferenceSeconds ?? 0) > 60;
                    const notes: string[] = [];
                    if (comparison.betterMatchRouteCode) notes.push(`se parece más a ${routeLabel(comparison.betterMatchRouteCode)} (${comparison.betterMatchDifferenceSeconds} s)`);
                    if (comparison.isOneSlotLate) notes.push("coincide con la app un cuarto de hora antes");
                    if (!comparison.comparedSlots) notes.push("sin valores para comparar");
                    return (
                      <tr key={comparison.routeCode} className={notes.length || isFar ? "is-flagged" : ""}>
                        <td>
                          <b>{routeLabel(comparison.routeCode)}</b>
                        </td>
                        <td>{lastSlot ? `${lastSlot} · ${formatSeconds(pastedValues[lastSlot])}` : "—"}</td>
                        <td>{formatSeconds(appValue)}</td>
                        <td>{comparison.averageDifferenceSeconds === null ? "—" : `${comparison.averageDifferenceSeconds} s en ${comparison.comparedSlots} filas`}</td>
                        <td>{notes.join(" · ") || (isFar ? "difiere más de 1 min" : "ok")}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </details>
        {result && focusSlot && (
          <>
            <section className="publish-section">
              <div className="eyebrow">
                {result.day === today ? "Para publicar a las" : "Último del turno,"} {focusSlot}
                {isUsingPaste && pasted ? " · con los tiempos pegados" : ""}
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
