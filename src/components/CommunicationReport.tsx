// "Reporte de comunicación", the content of its own right drawer (src/components/CommunicationDrawer.tsx).
// "Generar" asks Apps Script (?src=ttreport, handleCommunicationReport in apps-script/TravelTimes.gs) for the
// 10 whole minutes before now, one Acyclica value per minute, for six fixed "Total" routes. The table can be
// copied for Excel like the Acyclica table. The report is generated on its own every time the drawer is opened
// (src/useWhenShown.ts); "Generar" asks again while it stays open.

import { useState, type ReactElement } from "react";
import { Icon } from "../icons";
import { useWhenShown } from "../useWhenShown";
import { fetchApiText, friendlyLoadError } from "../api";
import { formatTravelTime } from "../travelTimes/timeWindow";
import { copyTableForExcel, type ExcelCell } from "../travelTimes/excelClipboard";

// One route of the report, as Apps Script sends it.
interface ReportColumn {
  code: string;
  id: number;
  name: string;
  values: Array<number | null>;
  error?: string;
}

// The whole answer of ?src=ttreport. `firstMinute` is the epoch time of the first row.
interface CommunicationReportData {
  generatedAt: number;
  firstMinute: number;
  minuteCount: number;
  columns: ReportColumn[];
}

interface CommunicationReportProps {
  // Whether the drawer around the report is open.
  isOpen: boolean;
  onNotify: (message: string, isOk: boolean) => void;
}

interface LoadStatus {
  message: string;
  isError: boolean;
}

const MINUTE_MILLISECONDS: number = 60000;

// "25:34 (26)": the Acyclica time plus the whole minutes to communicate, rounded to the nearest minute
// (from :30 up goes to the next one). Empty minutes show an em dash.
function formatWithRoundedMinutes(milliseconds: number | null | undefined): string {
  if (milliseconds === null || milliseconds === undefined) return "—";
  return `${formatTravelTime(milliseconds)} (${Math.round(Math.round(milliseconds / 1000) / 60)})`;
}

// Uruguay is UTC-3 all year, so a fixed offset gives Montevideo's clock.
const MONTEVIDEO_OFFSET_MILLISECONDS: number = -3 * 3600000;

// "14:40" (24-hour Montevideo time), as the operators write it in the report.
function formatMinuteLabel(timestamp: number): string {
  return new Date(timestamp + MONTEVIDEO_OFFSET_MILLISECONDS).toISOString().slice(11, 16);
}

export function CommunicationReport({ isOpen, onNotify }: CommunicationReportProps): ReactElement {
  const [report, setReport] = useState<CommunicationReportData | null>(null);
  const [status, setStatus] = useState<LoadStatus>({ message: "", isError: false });
  const [isLoading, setIsLoading] = useState<boolean>(false);

  // Loads the last 10 minutes and reports which routes failed, if any.
  const generate = async (): Promise<void> => {
    setIsLoading(true);
    setStatus({ message: "Cargando…", isError: false });
    try {
      const loadedReport: CommunicationReportData = JSON.parse(await fetchApiText("ttreport"));
      setReport(loadedReport);
      const failedColumns: ReportColumn[] = loadedReport.columns.filter((column: ReportColumn) => column.error);
      const lastMinute: number = loadedReport.firstMinute + (loadedReport.minuteCount - 1) * MINUTE_MILLISECONDS;
      setStatus({
        message:
          `${formatMinuteLabel(loadedReport.firstMinute)} a ${formatMinuteLabel(lastMinute)} · pedido ${formatMinuteLabel(loadedReport.generatedAt)}` +
          (failedColumns.length ? " · " + failedColumns.map((column: ReportColumn) => `${column.code}: ${column.error}`).join(", ") : ""),
        isError: failedColumns.length === loadedReport.columns.length,
      });
    } catch (error) {
      setStatus({ message: "No se pudo cargar: " + friendlyLoadError(error instanceof Error ? error.message : String(error)).replace(/^no se pudo actualizar; /, ""), isError: true });
    } finally {
      setIsLoading(false);
    }
  };

  // Opening the drawer brings a fresh report, unless one is already on its way.
  useWhenShown(isOpen, () => {
    if (!isLoading) void generate();
  });

  // Row indexes from the newest minute to the oldest: the first row is the one to communicate.
  const rowIndexes: number[] = report ? Array.from({ length: report.minuteCount }, (_unused: unknown, index: number) => report.minuteCount - 1 - index) : [];
  const minuteStartOf = (rowIndex: number): number => (report ? report.firstMinute + rowIndex * MINUTE_MILLISECONDS : 0);

  // Copies a header row with the route names, then one row per minute. Values are text so Excel keeps "26:51".
  const copyReport = async (): Promise<void> => {
    if (!report) return onNotify("Primero generá el reporte", false);
    const header: ExcelCell[] = [{ text: "Hora", isText: true }, ...report.columns.map((column: ReportColumn): ExcelCell => ({ text: column.name, isText: true }))];
    const rows: ExcelCell[][] = rowIndexes.map((rowIndex: number) => [
      { text: formatMinuteLabel(minuteStartOf(rowIndex)), isText: true },
      ...report.columns.map((column: ReportColumn): ExcelCell => ({ text: formatWithRoundedMinutes(column.values[rowIndex]), isText: true, alignment: "right" })),
    ]);
    const isCopied: boolean = await copyTableForExcel([header, ...rows]);
    onNotify(isCopied ? `Reporte copiado (${rows.length} minutos)` : "No se pudo copiar", isCopied);
  };

  return (
    <>
      <div className="travel-head">
        <div className="travel-controls">
          <p className="small muted grow" style={{ margin: 0 }}>
            Los 10 minutos anteriores a cuando abrís el reporte o tocás Generar, del más nuevo al más viejo. El primero es el que se publica.
          </p>
          <button type="button" className="button primary with-brackets" onClick={() => void generate()} disabled={isLoading}>
            <Icon name="refresh-cw" size={14} className={isLoading ? "is-spinning" : ""} /> {isLoading ? "Generando…" : "Generar"} <span className="arrow">→</span>
          </button>
          <button type="button" className="button" onClick={() => void copyReport()} disabled={!report}>
            <Icon name="copy" size={14} /> Copiar tabla
          </button>
        </div>
        <div className={`status-line ${status.isError ? "is-error" : status.message && !isLoading ? "is-ok" : ""}`}>
          {status.message || "Rambla, Av Italia, 8 de Octubre, Gral Flores, VMS 6.2 y VMS 6.3."}
        </div>
      </div>
      <div className="travel-scroll">
        {report && (
          <table className="travel-table">
            <thead>
              <tr>
                <th>Hora</th>
                {report.columns.map((column: ReportColumn) => (
                  <th key={column.id} className={column.error ? "is-error" : ""} title={column.error || column.name}>
                    <b>{column.code}</b>
                    {column.name.replace(/^(VMS\s*\S+\s*)?Total\s*-\s*/i, "")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rowIndexes.map((rowIndex: number, position: number) => (
                <tr key={rowIndex} className={position === 0 ? "is-to-publish" : ""}>
                  <td>
                    {formatMinuteLabel(minuteStartOf(rowIndex))}
                    {position === 0 && <span className="publish-tag">publicar</span>}
                  </td>
                  {report.columns.map((column: ReportColumn) => {
                    const value: number | null = column.values[rowIndex];
                    return (
                      <td key={column.id} className={value === null ? "is-empty" : ""}>
                        {formatWithRoundedMinutes(value)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
