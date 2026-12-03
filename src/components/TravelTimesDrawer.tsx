// Bottom drawer with the Acyclica travel-times table (14 VMS routes, one value every 15 minutes).
// It is opened from the "Tiempos de viaje" tile in the left sidebar (src/components/Sidebar.tsx),
// and App keeps it mounted so the chosen day and range survive closing and reopening.
//
// Data comes from the server's /api/tt proxy (shared cache, so many operators cause one Apps Script call).
// The default range is the evening shift; for today it grows one row per quarter hour, reloading itself
// shortly after each boundary while the drawer is open.

import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import type { TravelTimeColumn, TravelTimeTable } from "../../shared/types";
import { Icon } from "../icons";
import { copyPlainText, formatClockTime } from "../format";
import {
  SLOT_LABELS,
  defaultSlotRange,
  formatTravelTime,
  millisecondsUntilNextSlot,
  montevideoToday,
  shiftDay,
  type SlotRange,
} from "../travelTimes/timeWindow";

interface TravelTimesDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onNotify: (message: string, isOk: boolean) => void;
}

interface LoadStatus {
  message: string;
  isError: boolean;
}

// Wait this long after a quarter hour starts before reloading, so the new slot already has a reading.
const RELOAD_DELAY_AFTER_BOUNDARY_MILLISECONDS: number = 30000;

export function TravelTimesDrawer({ isOpen, onClose, onNotify }: TravelTimesDrawerProps): ReactElement {
  const [day, setDay] = useState<string>(montevideoToday());
  const [table, setTable] = useState<TravelTimeTable | null>(null);
  const [status, setStatus] = useState<LoadStatus>({ message: "", isError: false });
  // null means "automatic": the range follows defaultSlotRange and the clock.
  const [chosenFromSlot, setChosenFromSlot] = useState<number | null>(null);
  const [chosenToSlot, setChosenToSlot] = useState<number | null>(null);
  // Bumped at every quarter hour so the automatic range and the data move forward.
  const [clockTick, setClockTick] = useState<number>(0);

  const today: string = montevideoToday();
  const isToday: boolean = day === today;

  // The rows on screen: automatic defaults, overridden by whatever the user picked.
  const slotRange: SlotRange = useMemo(() => {
    const automaticRange: SlotRange = defaultSlotRange(day);
    const fromSlot: number = chosenFromSlot ?? automaticRange.fromSlot;
    const toSlot: number = Math.max(fromSlot, chosenToSlot ?? automaticRange.toSlot);
    return { fromSlot, toSlot };
    // clockTick is a dependency on purpose: it re-evaluates the time-based default every quarter hour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, chosenFromSlot, chosenToSlot, clockTick]);

  const visibleSlots: number[] = useMemo(
    () => Array.from({ length: slotRange.toSlot - slotRange.fromSlot + 1 }, (_unused: unknown, offset: number) => slotRange.fromSlot + offset),
    [slotRange],
  );

  // Loads one day. `forceRefresh` asks Apps Script to recompute instead of serving its cached copy.
  const loadTable = useCallback(async (requestedDay: string, forceRefresh: boolean): Promise<void> => {
    setStatus({ message: "Cargando…", isError: false });
    try {
      const response: Response = await fetch(`/api/tt?day=${requestedDay}${forceRefresh ? "&refresh=1" : ""}`, { cache: "no-store" });
      const text: string = await response.text();
      if (!response.ok) throw new Error(text.slice(0, 160) || `HTTP ${response.status}`);
      const loadedTable: TravelTimeTable = JSON.parse(text);
      // The render only uses a table whose day matches the selected day, so a slow answer for an old day is harmless.
      setTable(loadedTable);
      const failedColumns: TravelTimeColumn[] = loadedTable.columns.filter((column: TravelTimeColumn) => column.error);
      setStatus({
        message:
          `${loadedTable.columns.length - failedColumns.length}/${loadedTable.columns.length} rutas · actualizado ${formatClockTime(loadedTable.generatedAt)}` +
          (failedColumns.length ? " · " + failedColumns.map((column: TravelTimeColumn) => `${column.code}: ${column.error}`).join(", ") : ""),
        isError: failedColumns.length === loadedTable.columns.length,
      });
    } catch (error) {
      setStatus({ message: "No se pudo cargar: " + (error instanceof Error ? error.message : String(error)), isError: true });
    }
  }, []);

  // Load when the drawer opens or the day changes.
  useEffect(() => {
    if (isOpen) void loadTable(day, false);
  }, [isOpen, day, loadTable]);

  // While open on today, wake up just after each quarter hour: move the automatic range and fetch new data.
  useEffect(() => {
    if (!isOpen || !isToday) return;
    const timer: number = window.setTimeout(() => {
      setClockTick((previous: number) => previous + 1);
      void loadTable(day, true);
    }, millisecondsUntilNextSlot() + RELOAD_DELAY_AFTER_BOUNDARY_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [isOpen, isToday, day, clockTick, loadTable]);

  // Changing the day resets the range to automatic and clears the old table so stale numbers never show.
  const changeDay = (nextDay: string): void => {
    setDay(nextDay > today ? today : nextDay);
    setChosenFromSlot(null);
    setChosenToSlot(null);
    setTable(null);
  };

  const dayLabel: string = day.replace(/-/g, "/");
  const columns: TravelTimeColumn[] = table && table.day === day ? table.columns : [];

  // Copies the visible rows for Excel: rich HTML whose cells are marked as text (so "25:41" is not
  // turned into a clock time) plus tab-separated plain text as a fallback.
  const copyTable = async (): Promise<void> => {
    if (!columns.length) return onNotify("No hay datos para copiar", false);
    const plainText: string = visibleSlots
      .map((slot: number) => `${SLOT_LABELS[slot]} ${dayLabel}\t` + columns.map((column: TravelTimeColumn) => formatTravelTime(column.values[slot])).join("\t"))
      .join("\n");
    const textCell = (text: string, alignment: string): string => `<td style="mso-number-format:'\\@';text-align:${alignment}">${text}</td>`;
    const html: string =
      "<table><tbody>" +
      visibleSlots
        .map((slot: number) => "<tr>" + textCell(`${SLOT_LABELS[slot]} ${dayLabel}`, "left") + columns.map((column: TravelTimeColumn) => textCell(formatTravelTime(column.values[slot]), "right")).join("") + "</tr>")
        .join("") +
      "</tbody></table>";
    let isCopied: boolean = false;
    try {
      if (window.ClipboardItem && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([plainText], { type: "text/plain" }) }),
        ]);
        isCopied = true;
      }
    } catch {
      isCopied = false;
    }
    if (!isCopied) isCopied = await copyPlainText(plainText);
    onNotify(isCopied ? `Tabla copiada (${visibleSlots.length} filas)` : "No se pudo copiar", isCopied);
  };

  const isAutomatic: boolean = chosenFromSlot === null && chosenToSlot === null;

  return (
    <section className={`bottom-drawer ${isOpen ? "" : "is-hidden"}`} aria-label="Tiempos de viaje" aria-hidden={!isOpen}>
      <header className="bottom-drawer-head">
        <div className="bottom-drawer-title">
          <div className="grow">
            <div className="eyebrow">Acyclica · cada 15 min</div>
            <h2 className="split-title">
              Tiempos de viaje. <em>Strength en mm:ss.</em>
            </h2>
          </div>
          <button className="icon-button" onClick={onClose} title="Cerrar" aria-label="Cerrar tiempos de viaje">
            <Icon name="x" size={20} />
          </button>
        </div>
        <div className="travel-controls">
          <div className="control">
            <span className="field-label">Día</span>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button className="icon-button" onClick={() => changeDay(shiftDay(day, -1))} title="Día anterior" aria-label="Día anterior">
                <Icon name="chevron-left" size={18} />
              </button>
              <input className="text-input" type="date" value={day} max={today} onChange={(changeEvent) => changeEvent.target.value && changeDay(changeEvent.target.value)} />
              <button className="icon-button" onClick={() => changeDay(shiftDay(day, 1))} disabled={isToday} title="Día siguiente" aria-label="Día siguiente">
                <Icon name="chevron-right" size={18} />
              </button>
            </div>
          </div>
          <label className="control">
            <span className="field-label">Desde</span>
            <select className="select-input" value={slotRange.fromSlot} onChange={(changeEvent) => setChosenFromSlot(Number(changeEvent.target.value))}>
              {SLOT_LABELS.map((label: string, slot: number) => (
                <option key={label} value={slot}>{label}</option>
              ))}
            </select>
          </label>
          <label className="control">
            <span className="field-label">Hasta</span>
            <select className="select-input" value={slotRange.toSlot} onChange={(changeEvent) => setChosenToSlot(Number(changeEvent.target.value))}>
              {SLOT_LABELS.map((label: string, slot: number) => (
                <option key={label} value={slot} disabled={slot < slotRange.fromSlot}>{label}</option>
              ))}
            </select>
          </label>
          {!isAutomatic && (
            <button className="text-link" onClick={() => { setChosenFromSlot(null); setChosenToSlot(null); }}>
              Turno tarde
            </button>
          )}
          <span className="grow" />
          {!isToday && (
            <button className="button" onClick={() => changeDay(today)}>Hoy</button>
          )}
          <button className="button" onClick={() => void loadTable(day, true)}>
            <Icon name="refresh-cw" size={14} /> Actualizar
          </button>
          <button className="button primary with-brackets" onClick={() => void copyTable()}>
            <Icon name="copy" size={14} /> Copiar tabla <span className="arrow">→</span>
          </button>
        </div>
        <div className={`status-line ${status.isError ? "is-error" : status.message && !status.message.startsWith("Cargando") ? "is-ok" : ""}`}>
          {status.message || " "}
          {isAutomatic && isToday && <span className="muted"> · se extiende cada 15 min</span>}
        </div>
      </header>
      <div className="travel-scroll">
        {columns.length > 0 && (
          <table className="travel-table">
            <thead>
              <tr>
                <th>Hora</th>
                {columns.map((column: TravelTimeColumn) => (
                  <th key={column.code} className={column.error ? "is-error" : ""} title={column.error || column.name}>
                    <b>{column.code}</b>
                    {(column.name || "").replace(/^VMS\s*\S+\s*/i, "")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleSlots.map((slot: number) => (
                <tr key={slot} className={isAutomatic && isToday && slot === slotRange.toSlot ? "is-latest" : ""}>
                  <td>
                    {SLOT_LABELS[slot]} <span className="muted small">{dayLabel}</span>
                  </td>
                  {columns.map((column: TravelTimeColumn) => {
                    const value: number | null | undefined = column.values[slot];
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
    </section>
  );
}
