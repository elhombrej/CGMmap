// Right drawer (the wide one) for travel times. It is opened from the "Tiempos de viaje" tile in the left
// sidebar (src/components/Sidebar.tsx), and App keeps it mounted so both tabs keep their results when the
// drawer is closed and reopened.
//
// Three tabs:
// - "Para publicar" (PublishList.tsx, shown first): the minutes ready to publish on each VMS sign, calculated
//   like column X of the workbook, plus "Copiar reporte" in the layout of its "Reporte Final" sheet.
// - "Tabla Acyclica" (this file): the raw Acyclica table, one value every 15 minutes, for the routes of one
//   shift: "Mañana" (the 7 morning points) or "Tarde" (the 14 evening VMS signs). Both "Para publicar" and
//   this tab have their own Mañana / Tarde switch; the shifts are defined in src/travelTimes/shifts.ts.
// - "Configuración" (TravelTimesSettings.tsx): updates the history behind "Para publicar" from the workbook.
//
// The tab in sight loads on its own when the drawer is opened or the tab is chosen (src/useWhenShown.ts), so
// "Buscar" and "Calcular" are only needed after changing the form. Every day asked for costs one Apps
// Script call (?src=tt, see src/api.ts), and a day not in Apps Script's cache costs one Acyclica call per route
// of both shifts (21). The table form starts on today's part of the chosen shift (its start up to the quarter
// hour that has already started, see src/travelTimes/timeWindow.ts), and a range may span several days, one
// request per day. The shift switch starts on the morning before noon and on the evening after.

import { useMemo, useRef, useState, type ReactElement } from "react";
import type { TravelTimeColumn, TravelTimeTable } from "../../shared/types";
import { Icon } from "../icons";
import { formatClockTime } from "../format";
import { copyTableForExcel, type ExcelCell } from "../travelTimes/excelClipboard";
import { PublishList } from "./PublishList";
import { TravelTimesSettings } from "./TravelTimesSettings";
import { fetchApiText, friendlyLoadError } from "../api";
import { useWhenShown } from "../useWhenShown";
import {
  SLOT_LABELS,
  currentMontevideoSlot,
  defaultSlotRange,
  formatTravelTime,
  montevideoToday,
  shiftDay,
} from "../travelTimes/timeWindow";
import { columnShiftName, currentShiftName, routeLabel, SHIFT_NAMES, SHIFTS, type ShiftName } from "../travelTimes/shifts";

interface TravelTimesDrawerProps {
  isOpen: boolean;
  userName: string;
  onClose: () => void;
  onNotify: (message: string, isOk: boolean) => void;
}

interface LoadStatus {
  message: string;
  isError: boolean;
}

type DrawerTab = "publish" | "table" | "settings";

const TITLE_BY_TAB: Record<DrawerTab, string> = { publish: "Listos para publicar.", table: "Strength en mm:ss.", settings: "Configuración." };

// One end of the searched range: a Montevideo day and a 15-minute slot of it.
interface RangeEnd {
  day: string;
  slot: number;
}

// One table row: a slot of a day.
interface ResultRow {
  day: string;
  slot: number;
}

// What the last "Buscar" returned: the rows to show and the loaded table of each day.
interface SearchResult {
  rows: ResultRow[];
  tablesByDay: Map<string, TravelTimeTable>;
  columns: TravelTimeColumn[];
}

// A wider range would quietly spend many API calls, so it is refused with a message instead.
const MAXIMUM_SEARCH_DAYS: number = 7;

// Today's part of a shift, as the form's starting values.
function shiftRange(shiftName: ShiftName): { start: RangeEnd; end: RangeEnd } {
  const today: string = montevideoToday();
  const shift = SHIFTS[shiftName];
  const range = defaultSlotRange(today, { fromSlot: shift.firstSlot, toSlot: shift.lastSlot });
  return { start: { day: today, slot: range.fromSlot }, end: { day: today, slot: range.toSlot } };
}

// Comparable number for a day + slot, so ranges can be checked and walked.
function rangePosition(rangeEnd: RangeEnd): number {
  return Date.parse(rangeEnd.day + "T00:00:00Z") / 86400000 * 96 + rangeEnd.slot;
}

// Column title without the parts every route repeats: "VMS 2.1a Jackson - ..." -> "Jackson - ...",
// "ORET Av. Italia: French > H.Yrigoyen (Desde 18/01/17)" -> "Av. Italia: French > H.Yrigoyen".
function shortRouteName(routeName: string | undefined): string {
  return (routeName || "").replace(/^VMS\s*\S+\s*/i, "").replace(/^ORET:?\s*/i, "").replace(/\s*\(desde[^)]*\)\s*$/i, "");
}

// Lists every day from `firstDay` to `lastDay`, inclusive.
function listDays(firstDay: string, lastDay: string): string[] {
  const days: string[] = [];
  for (let day: string = firstDay; day <= lastDay; day = shiftDay(day, 1)) days.push(day);
  return days;
}

export function TravelTimesDrawer({ isOpen, userName, onClose, onNotify }: TravelTimesDrawerProps): ReactElement {
  const [activeTab, setActiveTab] = useState<DrawerTab>("publish");
  // The shift whose routes the table shows, and whose hours the untouched form follows.
  const [tableShift, setTableShift] = useState<ShiftName>(() => currentShiftName());
  const [rangeStart, setRangeStart] = useState<RangeEnd>(() => shiftRange(tableShift).start);
  const [rangeEnd, setRangeEnd] = useState<RangeEnd>(() => shiftRange(tableShift).end);
  // Until the operator edits the form, it follows the clock (refreshed each time the drawer opens).
  const [hasEditedRange, setHasEditedRange] = useState<boolean>(false);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [status, setStatus] = useState<LoadStatus>({ message: "", isError: false });
  const [isSearching, setIsSearching] = useState<boolean>(false);
  // Past days never change, so they are kept here and not asked for again in this session.
  const pastDayTablesReference = useRef<Map<string, TravelTimeTable>>(new Map());
  // Numbers the searches, so a slow earlier answer never replaces a later one.
  const latestSearchReference = useRef<number>(0);
  // Whether the operator chose the shift by hand; until then opening the tab follows the clock.
  const hasPickedShiftReference = useRef<boolean>(false);

  const today: string = montevideoToday();

  const updateStart = (changes: Partial<RangeEnd>): void => {
    setRangeStart((previous: RangeEnd) => ({ ...previous, ...changes }));
    setHasEditedRange(true);
  };
  const updateEnd = (changes: Partial<RangeEnd>): void => {
    setRangeEnd((previous: RangeEnd) => ({ ...previous, ...changes }));
    setHasEditedRange(true);
  };
  const resetToShift = (): void => {
    const range = shiftRange(tableShift);
    setRangeStart(range.start);
    setRangeEnd(range.end);
    setHasEditedRange(false);
  };
  // Switching the shift also brings the form back to that shift's hours, even after a manual edit:
  // the morning routes have nothing useful at evening hours, and the other way round.
  const switchTableShift = (shiftName: ShiftName): void => {
    hasPickedShiftReference.current = true;
    const range = shiftRange(shiftName);
    setTableShift(shiftName);
    setRangeStart(range.start);
    setRangeEnd(range.end);
    setHasEditedRange(false);
    void search(range.start, range.end, shiftName);
  };

  // Why a range cannot be searched, or null when it is fine.
  const findRangeProblem = (start: RangeEnd, end: RangeEnd): string | null => {
    if (!start.day || !end.day) return "Elegí fecha de inicio y de fin.";
    if (start.day > today || end.day > today) return "No hay datos de días futuros.";
    if (rangePosition(end) < rangePosition(start)) return "El fin tiene que ser después del inicio.";
    if (listDays(start.day, end.day).length > MAXIMUM_SEARCH_DAYS) return `Elegí como máximo ${MAXIMUM_SEARCH_DAYS} días.`;
    return null;
  };
  // The same check for what the form holds now.
  const validationMessage: string | null = findRangeProblem(rangeStart, rangeEnd);

  // Loads each day of the range (past days from memory when possible), then builds the rows.
  // Rows of today stop at the quarter hour that has already started, because later slots have no data yet.
  const search = async (start: RangeEnd = rangeStart, end: RangeEnd = rangeEnd, shiftName: ShiftName = tableShift): Promise<void> => {
    const rangeProblem: string | null = findRangeProblem(start, end);
    if (rangeProblem) return setStatus({ message: rangeProblem, isError: true });
    latestSearchReference.current += 1;
    const searchNumber: number = latestSearchReference.current;
    const days: string[] = listDays(start.day, end.day);
    const tablesByDay: Map<string, TravelTimeTable> = new Map();
    setIsSearching(true);
    try {
      for (const [dayIndex, day] of days.entries()) {
        const rememberedTable: TravelTimeTable | undefined = pastDayTablesReference.current.get(day);
        if (rememberedTable) {
          tablesByDay.set(day, rememberedTable);
          continue;
        }
        setStatus({ message: days.length > 1 ? `Cargando día ${dayIndex + 1} de ${days.length}…` : "Cargando…", isError: false });
        const loadedTable: TravelTimeTable = JSON.parse(await fetchApiText("tt", { day }));
        tablesByDay.set(day, loadedTable);
        if (day < today) pastDayTablesReference.current.set(day, loadedTable);
      }
    } catch (error) {
      if (searchNumber !== latestSearchReference.current) return;
      setIsSearching(false);
      return setStatus({ message: "No se pudo cargar: " + friendlyLoadError(error instanceof Error ? error.message : String(error)).replace(/^no se pudo actualizar; /, ""), isError: true });
    }
    if (searchNumber !== latestSearchReference.current) return;
    setIsSearching(false);

    const lastAvailableSlot: number = currentMontevideoSlot();
    const rows: ResultRow[] = [];
    days.forEach((day: string) => {
      const firstSlot: number = day === start.day ? start.slot : 0;
      let lastSlot: number = day === end.day ? end.slot : SLOT_LABELS.length - 1;
      if (day === today) lastSlot = Math.min(lastSlot, lastAvailableSlot);
      for (let slot: number = firstSlot; slot <= lastSlot; slot += 1) rows.push({ day, slot });
    });
    // All columns are kept; the table shows those of the selected shift (see `shownColumns`).
    const columns: TravelTimeColumn[] = tablesByDay.get(days[0])?.columns ?? [];
    setResult({ rows, tablesByDay, columns });

    const shiftColumns: TravelTimeColumn[] = columns.filter((column: TravelTimeColumn) => columnShiftName(column) === shiftName);
    const failedColumns: TravelTimeColumn[] = shiftColumns.filter((column: TravelTimeColumn) => column.error);
    const newestTable: TravelTimeTable | undefined = tablesByDay.get(days[days.length - 1]);
    setStatus({
      message:
        `${rows.length} filas · ${shiftColumns.length - failedColumns.length}/${shiftColumns.length} rutas` +
        (newestTable ? ` · datos de ${formatClockTime(newestTable.generatedAt)}` : "") +
        (failedColumns.length ? " · " + failedColumns.map((column: TravelTimeColumn) => `${column.code}: ${column.error}`).join(", ") : ""),
      isError: shiftColumns.length > 0 && failedColumns.length === shiftColumns.length,
    });
  };

  // Coming into sight searches right away. An untouched form first moves to today's part of the current shift;
  // a range the operator edited is searched as it is.
  useWhenShown(isOpen && activeTab === "table", () => {
    const shiftName: ShiftName = hasPickedShiftReference.current ? tableShift : currentShiftName();
    const range = hasEditedRange ? { start: rangeStart, end: rangeEnd } : shiftRange(shiftName);
    setTableShift(shiftName);
    setRangeStart(range.start);
    setRangeEnd(range.end);
    void search(range.start, range.end, shiftName);
  });

  // The columns of the selected shift, in the backend's order. Switching the shift after "Buscar" just
  // shows the other shift's routes of the same days, without asking Apps Script again.
  const shownColumns: TravelTimeColumn[] = useMemo(
    () => (result ? result.columns.filter((column: TravelTimeColumn) => columnShiftName(column) === tableShift) : []),
    [result, tableShift],
  );

  // The value of one route in one row, matched by route code because each day has its own table.
  const readValue = (row: ResultRow, column: TravelTimeColumn): number | null | undefined =>
    result?.tablesByDay.get(row.day)?.columns.find((dayColumn: TravelTimeColumn) => dayColumn.code === column.code)?.values[row.slot];

  const formatRowLabel = (row: ResultRow): string => `${SLOT_LABELS[row.slot]} ${row.day.replace(/-/g, "/")}`;

  // Copies the rows for Excel. Values are marked as text so "25:41" is not turned into a clock time.
  const copyTable = async (): Promise<void> => {
    if (!result || !result.rows.length) return onNotify("Primero buscá un rango", false);
    const rows: ExcelCell[][] = result.rows.map((row: ResultRow) => [
      { text: formatRowLabel(row), isText: true },
      ...shownColumns.map((column: TravelTimeColumn): ExcelCell => ({ text: formatTravelTime(readValue(row, column)), isText: true, alignment: "right" })),
    ]);
    const isCopied: boolean = await copyTableForExcel(rows);
    onNotify(isCopied ? `Tabla copiada (${result.rows.length} filas)` : "No se pudo copiar", isCopied);
  };

  // Date input plus quarter-hour select, used for both ends of the range.
  const renderRangeEnd = (label: string, value: RangeEnd, onChange: (changes: Partial<RangeEnd>) => void): ReactElement => (
    <div className="control">
      <span className="field-label">{label}</span>
      <div className="range-end">
        <input className="text-input" type="date" value={value.day} max={today} onChange={(changeEvent) => onChange({ day: changeEvent.target.value })} aria-label={`${label}: fecha`} />
        <select className="select-input" value={value.slot} onChange={(changeEvent) => onChange({ slot: Number(changeEvent.target.value) })} aria-label={`${label}: hora`}>
          {SLOT_LABELS.map((slotLabel: string, slot: number) => (
            <option key={slotLabel} value={slot}>{slotLabel}</option>
          ))}
        </select>
      </div>
    </div>
  );

  const isSingleDay: boolean = rangeStart.day === rangeEnd.day;

  return (
    <aside className={`side-panel right travel-panel ${isOpen ? "" : "is-hidden"}`} aria-label="Tiempos de viaje" aria-hidden={!isOpen}>
      <header className="panel-header">
          <div className="grow">
            <div className="eyebrow">Acyclica · cada 15 min</div>
            <h2 className="split-title">
              Tiempos de viaje. <em>{TITLE_BY_TAB[activeTab]}</em>
            </h2>
          </div>
          <button className="icon-button" onClick={onClose} title="Cerrar" aria-label="Cerrar tiempos de viaje" style={{ color: "inherit" }}>
            <Icon name="x" size={20} />
          </button>
      </header>
      <div className="travel-tabs segmented" role="tablist" aria-label="Vista de tiempos de viaje">
        <button type="button" role="tab" aria-selected={activeTab === "publish"} className={activeTab === "publish" ? "is-on" : ""} onClick={() => setActiveTab("publish")}>
          Para publicar
        </button>
        <button type="button" role="tab" aria-selected={activeTab === "table"} className={activeTab === "table" ? "is-on" : ""} onClick={() => setActiveTab("table")}>
          Tabla Acyclica
        </button>
        <button type="button" role="tab" aria-selected={activeTab === "settings"} className={activeTab === "settings" ? "is-on" : ""} onClick={() => setActiveTab("settings")}>
          Configuración
        </button>
      </div>
      {/* The tabs stay mounted so switching keeps their results; the hidden ones are just not shown. */}
      <div className="travel-tab-body" hidden={activeTab !== "publish"}>
        <PublishList isShown={isOpen && activeTab === "publish"} userName={userName} onNotify={onNotify} />
      </div>
      <div className="travel-tab-body" hidden={activeTab !== "settings"}>
        <TravelTimesSettings isShown={isOpen && activeTab === "settings"} userName={userName} onNotify={onNotify} />
      </div>
      <div className="travel-tab-body" hidden={activeTab !== "table"}>
      <div className="travel-head">
        <form
          className="travel-controls"
          onSubmit={(submitEvent) => {
            submitEvent.preventDefault();
            void search();
          }}
        >
          <div className="control">
            <span className="field-label">Turno</span>
            <div className="segmented" role="group" aria-label="Turno de la tabla">
              {SHIFT_NAMES.map((shiftName: ShiftName) => (
                <button key={shiftName} type="button" className={tableShift === shiftName ? "is-on" : ""} aria-pressed={tableShift === shiftName} onClick={() => switchTableShift(shiftName)}>
                  {SHIFTS[shiftName].label}
                </button>
              ))}
            </div>
          </div>
          {renderRangeEnd("Desde", rangeStart, updateStart)}
          {renderRangeEnd("Hasta", rangeEnd, updateEnd)}
          {hasEditedRange && (
            <button type="button" className="text-link" onClick={resetToShift}>
              Turno {SHIFTS[tableShift].label.toLowerCase()} de hoy
            </button>
          )}
          <span className="grow" />
          <button type="submit" className="button primary with-brackets" disabled={isSearching || validationMessage !== null}>
            <Icon name="search" size={14} /> {isSearching ? "Buscando…" : "Buscar"} <span className="arrow">→</span>
          </button>
          <button type="button" className="button" onClick={() => void copyTable()} disabled={!result || !result.rows.length}>
            <Icon name="copy" size={14} /> Copiar tabla
          </button>
        </form>
        <div className={`status-line ${status.isError || validationMessage ? "is-error" : status.message && !isSearching ? "is-ok" : ""}`}>
          {validationMessage ??
            (status.message ||
              `Elegí el rango y tocá Buscar. ${isSingleDay ? "Es 1 consulta" : `Son ${listDays(rangeStart.day, rangeEnd.day).length} consultas, una por día`}.`)}
        </div>
      </div>
      <div className="travel-scroll">
        {result && shownColumns.length === 0 && result.columns.length > 0 && (
          <div className="status-line">Estos datos no traen las rutas de la {SHIFTS[tableShift].label.toLowerCase()}: tocá Buscar de nuevo.</div>
        )}
        {result && shownColumns.length > 0 && (
          <table className="travel-table">
            <thead>
              <tr>
                <th>Hora</th>
                {shownColumns.map((column: TravelTimeColumn) => (
                  <th key={column.code} className={column.error ? "is-error" : ""} title={column.error || column.name}>
                    <b>{routeLabel(column.code)}</b>
                    {shortRouteName(column.name)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row: ResultRow) => (
                <tr key={`${row.day}-${row.slot}`}>
                  <td>
                    {SLOT_LABELS[row.slot]} <span className="muted small">{row.day.replace(/-/g, "/")}</span>
                  </td>
                  {shownColumns.map((column: TravelTimeColumn) => {
                    const value: number | null | undefined = readValue(row, column);
                    return (
                      <td key={column.code} className={value === null || value === undefined ? "is-empty" : ""}>
                        {formatTravelTime(value)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      </div>
    </aside>
  );
}
