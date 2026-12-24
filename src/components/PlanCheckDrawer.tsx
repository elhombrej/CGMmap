// Right drawer of the "Validar planes" tile in the sidebar's "Herramientas" section (src/components/Sidebar.tsx).
// The operator picks "Mañana" (08:00) or "Tarde" (17:00) and "Validar" asks Omnia which plan each corner of the
// sheet was running at that hour today (src/planCheck/planCheck.ts). The result can be copied as the sheet's
// column or as a table of exceptions for an email (src/planCheck/planCheckClipboard.ts). App.tsx keeps the drawer
// mounted, so each shift keeps its last result. Opening the drawer or switching the shift validates on its own when
// there is no result of today, or retries the corners that failed; a complete result is not asked for again.
// When a corner cannot be checked, "Diagnosticar" (src/planCheck/planDiagnostics.ts) writes a report to copy.

import { useEffect, useRef, useState, type ReactElement } from "react";
import { Icon } from "../icons";
import { copyPlainText, formatClockTime } from "../format";
import { montevideoToday } from "../travelTimes/timeWindow";
import { OMNIA_LOGIN_MESSAGE, OMNIA_LOGIN_URL, type OmniaController } from "../controllers/useControllerStatus";
import { diagnoseController } from "../planCheck/planDiagnostics";
import { CHECKED_CORNERS, type CheckedCorner, type PlanShift } from "../planCheck/expectedPlans";
import { checkMoment, checkPlans, formatMontevideoDateTime, SHIFT_CHECK_TIMES, type PlanCheckRow } from "../planCheck/planCheck";
import { copyExceptionsTable, copyPlanColumn } from "../planCheck/planCheckClipboard";

interface PlanCheckDrawerProps {
  isOpen: boolean;
  // Written in the sheet's "Operador" row by "Copiar columna".
  operatorName: string;
  // Omnia's map layer (useControllerStatus, through App.tsx), used by the diagnostic to know each ControllerID.
  controllers: OmniaController[];
  onClose: () => void;
  onNotify: (message: string, isOk: boolean) => void;
}

// The last validation of one shift. `day` tells an old result apart from today's.
interface ShiftResult {
  day: string;
  checkedAt: number;
  rows: PlanCheckRow[];
}

const SHIFT_KEYS: PlanShift[] = ["morning", "evening"];

export function PlanCheckDrawer({ isOpen, operatorName, controllers, onClose, onNotify }: PlanCheckDrawerProps): ReactElement {
  const [shift, setShift] = useState<PlanShift>(() => (Date.now() < checkMoment(montevideoToday(), "evening") ? "morning" : "evening"));
  const [results, setResults] = useState<Partial<Record<PlanShift, ShiftResult>>>({});
  // The shift being validated and how far it is; only one validation runs at a time.
  const [progress, setProgress] = useState<{ shift: PlanShift; doneCount: number; totalCount: number } | null>(null);
  // Why the last press of "Validar" did nothing.
  const [refusal, setRefusal] = useState<string>("");
  // The last diagnostic report, and whether one is being written.
  const [diagnosis, setDiagnosis] = useState<string>("");
  const [isDiagnosing, setIsDiagnosing] = useState<boolean>(false);

  const today: string = montevideoToday();
  const storedResult: ShiftResult | undefined = results[shift];
  // Yesterday's validation is not shown: it must never be copied into today's column.
  const result: ShiftResult | null = storedResult && storedResult.day === today ? storedResult : null;
  const rows: PlanCheckRow[] = result?.rows ?? [];
  const exceptions: PlanCheckRow[] = rows.filter((row: PlanCheckRow) => row.outcome === "mismatch");
  const failedRows: PlanCheckRow[] = rows.filter((row: PlanCheckRow) => row.outcome === "error");
  const isRunningThisShift: boolean = progress?.shift === shift;
  const checkTime: string = SHIFT_CHECK_TIMES[shift].time;

  // Validates every corner, or with `shouldRetryFailedOnly` just the ones that failed, keeping the rest.
  const validate = async (shouldRetryFailedOnly: boolean): Promise<void> => {
    if (Date.now() < checkMoment(today, shift)) return setRefusal(`Todavía no son las ${checkTime}: probá más tarde.`);
    setRefusal("");
    const requestedShift: PlanShift = shift;
    const corners: CheckedCorner[] = shouldRetryFailedOnly ? failedRows.map((row: PlanCheckRow) => row.corner) : CHECKED_CORNERS;
    setProgress({ shift: requestedShift, doneCount: 0, totalCount: corners.length });
    const newRows: PlanCheckRow[] = await checkPlans(corners, today, requestedShift, (doneCount: number) => setProgress({ shift: requestedShift, doneCount, totalCount: corners.length }));
    const newRowsBySpot: Map<number, PlanCheckRow> = new Map(newRows.map((row: PlanCheckRow) => [row.corner.spot, row]));
    const mergedRows: PlanCheckRow[] = shouldRetryFailedOnly ? rows.map((row: PlanCheckRow) => newRowsBySpot.get(row.corner.spot) ?? row) : newRows;
    setResults((previous: Partial<Record<PlanShift, ShiftResult>>) => ({ ...previous, [requestedShift]: { day: today, checkedAt: Date.now(), rows: mergedRows } }));
    setProgress(null);
  };

  // The shift already handled since the drawer was opened, so a run that ends with failures is not repeated
  // over and over. A shift chosen while another one is validating is handled when that run ends.
  const handledShiftReference = useRef<PlanShift | null>(null);
  const isIdle: boolean = progress === null;
  useEffect(() => {
    if (!isOpen) {
      handledShiftReference.current = null;
      return;
    }
    if (!isIdle || handledShiftReference.current === shift) return;
    handledShiftReference.current = shift;
    if (!result) void validate(false);
    else if (failedRows.length > 0) void validate(true);
    // Only opening, switching the shift and finishing a run start a validation.
  }, [isOpen, shift, isIdle]);

  // Copies the Excel column, saying which cells were left empty.
  const copyColumn = async (): Promise<void> => {
    const isCopied: boolean = await copyPlanColumn(rows, operatorName);
    const emptyNote: string = failedRows.length ? ` · ${failedRows.length} sin validar quedaron vacíos` : "";
    onNotify(isCopied ? `Columna ${checkTime} copiada${emptyNote}` : "No se pudo copiar", isCopied);
  };

  // Copies the exceptions table for Outlook.
  const copyEmail = async (): Promise<void> => {
    const isCopied: boolean = await copyExceptionsTable(exceptions, shift);
    const missingNote: string = failedRows.length ? ` · faltan ${failedRows.length} sin validar` : "";
    onNotify(isCopied ? `Tabla de excepciones copiada (${exceptions.length})${missingNote}` : "No se pudo copiar", isCopied);
  };

  // Writes the report for the first corner that failed.
  const diagnose = async (): Promise<void> => {
    const spot: number | undefined = failedRows[0]?.corner.spot;
    if (spot === undefined) return;
    setIsDiagnosing(true);
    setDiagnosis("");
    const controllerId: string | null = controllers.find((controller: OmniaController) => controller.codeNumber === String(spot))?.identifier ?? null;
    setDiagnosis(await diagnoseController(spot, today, controllerId));
    setIsDiagnosing(false);
  };

  // Copies the report so it can be pasted into a chat or a message.
  const copyDiagnosis = async (): Promise<void> => {
    const isCopied: boolean = await copyPlainText(diagnosis);
    onNotify(isCopied ? "Diagnóstico copiado" : "No se pudo copiar", isCopied);
  };

  // The status line under the buttons.
  const statusMessage: string = isRunningThisShift
    ? `Consultando Omnia… ${progress?.doneCount} de ${progress?.totalCount}`
    : refusal ||
      (result
        ? `Plan a las ${checkTime} de hoy · ${rows.length - exceptions.length - failedRows.length} correctos · ${exceptions.length} excepciones · ${failedRows.length} sin validar · pedido ${formatClockTime(result.checkedAt)}`
        : `Compara el plan de cada cruce a las ${checkTime} de hoy con el esperado. Necesita una sesión de Omnia abierta.`);
  const hasProblem: boolean = !isRunningThisShift && (Boolean(refusal) || failedRows.length > 0);
  const needsLogin: boolean = failedRows.some((row: PlanCheckRow) => row.errorMessage === OMNIA_LOGIN_MESSAGE);

  return (
    <aside className={`side-panel right travel-panel ${isOpen ? "" : "is-hidden"}`} aria-label="Validar planes" aria-hidden={!isOpen}>
      <header className="panel-header">
        <div className="grow">
          <div className="eyebrow">Omnia · controladores</div>
          <h2 className="split-title">
            Validar planes. <em>{SHIFT_CHECK_TIMES[shift].label}, {checkTime}.</em>
          </h2>
        </div>
        <button className="icon-button" onClick={onClose} title="Cerrar" aria-label="Cerrar validar planes" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>

      <div className="travel-head">
        <div className="travel-controls">
          <div className="segmented" role="group" aria-label="Turno a validar">
            {SHIFT_KEYS.map((shiftKey: PlanShift) => (
              <button
                key={shiftKey}
                type="button"
                className={shift === shiftKey ? "is-on" : ""}
                aria-pressed={shift === shiftKey}
                onClick={() => {
                  setShift(shiftKey);
                  setRefusal("");
                }}
              >
                {SHIFT_CHECK_TIMES[shiftKey].label} {SHIFT_CHECK_TIMES[shiftKey].time}
              </button>
            ))}
          </div>
          <span className="grow" />
          <button type="button" className="button primary with-brackets" onClick={() => void validate(false)} disabled={progress !== null}>
            <Icon name="refresh-cw" size={14} className={isRunningThisShift ? "is-spinning" : ""} /> {isRunningThisShift ? "Validando…" : "Validar"} <span className="arrow">→</span>
          </button>
          {failedRows.length > 0 && (
            <button type="button" className="button" onClick={() => void validate(true)} disabled={progress !== null}>
              Reintentar {failedRows.length}
            </button>
          )}
          <button type="button" className="button" onClick={() => void copyColumn()} disabled={!result || isRunningThisShift}>
            <Icon name="copy" size={14} /> Copiar columna
          </button>
          <button type="button" className="button" onClick={() => void copyEmail()} disabled={!exceptions.length || isRunningThisShift}>
            <Icon name="copy" size={14} /> Copiar correo
          </button>
        </div>
        <div className={`status-line ${hasProblem ? "is-error" : result && !isRunningThisShift ? "is-ok" : ""}`}>{statusMessage}</div>
        {needsLogin && (
          <a className="text-link" href={OMNIA_LOGIN_URL} target="_blank" rel="noreferrer">
            Abrir Omnia
          </a>
        )}
      </div>

      <div className="travel-scroll">
        {(failedRows.length > 0 || diagnosis) && (
          <div className="plan-check-diagnosis">
            <div className="button-row">
              <button type="button" className="button" onClick={() => void diagnose()} disabled={isDiagnosing || progress !== null || !failedRows.length}>
                {isDiagnosing ? "Diagnosticando…" : failedRows.length ? `Diagnosticar SPOT ${failedRows[0].corner.spot}` : "Diagnosticar"}
              </button>
              {diagnosis && (
                <button type="button" className="button" onClick={() => void copyDiagnosis()}>
                  <Icon name="copy" size={14} /> Copiar diagnóstico
                </button>
              )}
            </div>
            {diagnosis && <textarea className="plan-check-report" readOnly value={diagnosis} aria-label="Diagnóstico" />}
          </div>
        )}
        {exceptions.length > 0 && (
          <>
            <div className="field-label plan-check-heading">Excepciones (lo que copia "Copiar correo")</div>
            <table className="travel-table plan-check-table">
              <thead>
                <tr>
                  <th>SPOT</th>
                  <th>Cruce</th>
                  <th>Plan ejecutado</th>
                  <th>Plan esperado</th>
                </tr>
              </thead>
              <tbody>
                {exceptions.map((row: PlanCheckRow) => (
                  <tr key={row.corner.spot}>
                    <td>{row.corner.spot}</td>
                    <td>{row.corner.corner}</td>
                    <td>{row.executedPlan}</td>
                    <td>{row.corner.plans[shift].label}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="field-label plan-check-heading">Todos los cruces</div>
          </>
        )}
        {result && (
          <table className="travel-table plan-check-table">
            <thead>
              <tr>
                <th>SPOT</th>
                <th>Cruce</th>
                <th>Plan ejecutado</th>
                <th>Vigente desde</th>
                <th>Plan esperado</th>
                <th>Valor</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row: PlanCheckRow) => (
                <tr key={row.corner.spot}>
                  <td>{row.corner.spot}</td>
                  <td>{row.corner.corner}</td>
                  <td>{row.outcome === "error" ? <span className="plan-check-error">{row.errorMessage}</span> : row.executedPlan}</td>
                  <td>
                    {row.reportedAt ? formatMontevideoDateTime(row.reportedAt) : "—"}
                    {row.note && <div className="small muted">{row.note}</div>}
                  </td>
                  <td>{row.corner.plans[shift].label}</td>
                  <td className={`plan-check-value is-${row.outcome}`}>{row.outcome === "match" ? "1" : row.outcome === "mismatch" ? "0" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </aside>
  );
}
