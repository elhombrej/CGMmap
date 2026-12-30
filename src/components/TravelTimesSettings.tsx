// "Configuración" tab of the travel-times drawer (TravelTimesDrawer.tsx renders it): updates the history behind "Para
// publicar" from a copy of the travel times workbook, for every operator.
//
// The operator drops the .xlsb (or picks it), this computer reads it (src/travelTimes/publishReferenceStore.ts and its
// worker), the tab shows what it found next to what is in use, and "Actualizar para todos" saves it. The workbook
// itself is never sent: only its averages, variations and limits. "Para publicar" loads them the next time it is shown.

import { useEffect, useRef, useState, type DragEvent, type ReactElement } from "react";
import { Icon } from "../icons";
import { useWhenShown } from "../useWhenShown";
import type { PublishRoute } from "../travelTimes/publishCalculator";
import type { WorkbookHistory } from "../travelTimes/historyWorkbook";
import { loadHistoryInUse, loadPublishedReference, readHistoryFile, saveHistory, type HistoryInUse } from "../travelTimes/publishReferenceStore";
import { routeLabel } from "../travelTimes/shifts";

interface TravelTimesSettingsProps {
  // Whether the drawer is open on this tab.
  isShown: boolean;
  userName: string;
  onNotify: (message: string, isOk: boolean) => void;
}

// What the tab is doing with the dropped file.
type FileStep =
  | { kind: "waiting"; problem: string }
  | { kind: "reading"; fileName: string; percent: number }
  | { kind: "ready"; fileName: string; found: WorkbookHistory; isSaving: boolean; problem: string };

const WAITING: FileStep = { kind: "waiting", problem: "" };

// "2026-12-04" -> "04/12/2026".
function formatDay(day: string): string {
  return day.split("-").reverse().join("/");
}

function formatSavedAt(timestamp: number): string {
  return new Date(timestamp).toLocaleString("es-UY", { timeZone: "America/Montevideo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

// The signs whose limits in the file differ from the ones in use: "2.1a: 10–25 pasa a 10–28 min".
function describeLimitChanges(inUse: HistoryInUse, found: WorkbookHistory): string[] {
  return inUse.reference.routes.flatMap((route: PublishRoute) => {
    const [minimum, maximum] = found.history.limits[route.routeCode];
    if (minimum === route.minimumMinutes && maximum === route.maximumMinutes) return [];
    return [`${routeLabel(route.routeCode)}: ${route.minimumMinutes}–${route.maximumMinutes} pasa a ${minimum}–${maximum} min`];
  });
}

export function TravelTimesSettings({ isShown, userName, onNotify }: TravelTimesSettingsProps): ReactElement {
  const [inUse, setInUse] = useState<HistoryInUse | null>(null);
  const [step, setStep] = useState<FileStep>(WAITING);
  const [isDraggedOver, setIsDraggedOver] = useState<boolean>(false);
  const fileInputReference = useRef<HTMLInputElement>(null);
  const cancelReadingReference = useRef<(() => void) | null>(null);

  // Another operator may have saved a newer history, so it is asked for each time the tab is shown.
  useWhenShown(isShown, () => void loadHistoryInUse().then(setInUse));
  useEffect(() => () => cancelReadingReference.current?.(), []);

  const readFile = async (file: File): Promise<void> => {
    if (!/\.xlsb$/i.test(file.name)) return setStep({ kind: "waiting", problem: `“${file.name}” no es una planilla .xlsb.` });
    setStep({ kind: "reading", fileName: file.name, percent: 0 });
    try {
      const reading = readHistoryFile(file, await loadPublishedReference(), (part: number) => setStep({ kind: "reading", fileName: file.name, percent: Math.floor(part * 100) }));
      cancelReadingReference.current = reading.cancel;
      const found: WorkbookHistory = await reading.result;
      setStep({ kind: "ready", fileName: file.name, found, isSaving: false, problem: "" });
    } catch (error) {
      setStep({ kind: "waiting", problem: error instanceof Error ? error.message : String(error) });
    }
  };

  const cancel = (): void => {
    cancelReadingReference.current?.();
    setStep(WAITING);
  };

  const save = async (ready: Extract<FileStep, { kind: "ready" }>): Promise<void> => {
    setStep({ ...ready, isSaving: true, problem: "" });
    try {
      setInUse(await saveHistory(ready.found.history, userName));
      setStep(WAITING);
      onNotify("Histórico actualizado para todos", true);
    } catch (error) {
      console.warn("[Mapa CGM] guardar histórico:", error);
      setStep({ ...ready, isSaving: false, problem: "No se pudo guardar. Se sigue usando el histórico anterior. Probá de nuevo." });
    }
  };

  // The whole tab takes the drop, so a file released beside the box does not make the browser open it.
  const handleDrop = (dropEvent: DragEvent): void => {
    dropEvent.preventDefault();
    setIsDraggedOver(false);
    const file: File | undefined = dropEvent.dataTransfer.files[0];
    if (file && step.kind === "waiting") void readFile(file);
  };

  const limitChanges: string[] = step.kind === "ready" && inUse ? describeLimitChanges(inUse, step.found) : [];

  return (
    <div
      className="travel-scroll travel-settings"
      onDragOver={(dragEvent) => {
        dragEvent.preventDefault();
        setIsDraggedOver(true);
      }}
      onDragLeave={(dragEvent) => {
        if (!dragEvent.currentTarget.contains(dragEvent.relatedTarget as Node | null)) setIsDraggedOver(false);
      }}
      onDrop={handleDrop}
    >
      <section>
        <div className="eyebrow">Histórico en uso</div>
        {inUse ? (
          <>
            <p className="travel-settings-range">{formatDay(inUse.reference.historyFrom)} al {formatDay(inUse.reference.historyThrough)}</p>
            <p className="muted small">{inUse.saved ? `Lo actualizó ${inUse.saved.by} el ${formatSavedAt(inUse.saved.at)}.` : "Es el que viene con el mapa."}</p>
            {inUse.isUnconfirmed && <div className="status-line is-error">No se pudo consultar si hay uno más nuevo.</div>}
          </>
        ) : (
          <p className="muted small">Cargando…</p>
        )}
      </section>

      <section>
        <div className="eyebrow">Actualizar histórico</div>
        {step.kind === "waiting" && (
          <>
            <div className={`travel-dropzone ${isDraggedOver ? "is-over" : ""}`}>
              <Icon name="table" size={24} />
              <p>Soltá acá la planilla de tiempos de viaje (.xlsb)</p>
              <button type="button" className="button" onClick={() => fileInputReference.current?.click()}>Elegir archivo</button>
              <input
                ref={fileInputReference}
                type="file"
                accept=".xlsb"
                hidden
                onChange={(changeEvent) => {
                  const file: File | undefined = changeEvent.target.files?.[0];
                  changeEvent.target.value = "";   // so the same file can be picked again
                  if (file) void readFile(file);
                }}
              />
            </div>
            {step.problem && <div className="status-line is-error" role="alert">{step.problem}</div>}
            <p className="muted small">Tiene que ser una copia de la misma planilla, con las hojas “Historico Nº2” y “Tablas”. Se lee en esta computadora; se guardan solo los promedios, las variaciones y los límites.</p>
          </>
        )}
        {step.kind === "reading" && (
          <div className="travel-dropzone">
            <p>Leyendo “{step.fileName}”… {step.percent} %</p>
            <progress max={100} value={step.percent} aria-label="Lectura de la planilla" />
            <button type="button" className="text-link" onClick={cancel}>Cancelar</button>
          </div>
        )}
        {step.kind === "ready" && (
          <>
            <p className="muted small">{step.fileName}</p>
            <p className="travel-settings-range">{formatDay(step.found.history.from)} al {formatDay(step.found.history.through)}</p>
            {inUse && step.found.history.through < inUse.reference.historyThrough && (
              <div className="status-line is-error">Termina antes que el histórico en uso ({formatDay(inUse.reference.historyThrough)}). Fijate si es la planilla correcta.</div>
            )}
            {step.found.missingSlotCount > 0 && (
              <div className="status-line is-error">Faltan datos en {step.found.missingSlotCount} horarios: ahí no va a haber minutos para publicar.</div>
            )}
            {inUse && (limitChanges.length ? (
              <>
                <p>Cambian los límites de {limitChanges.length} {limitChanges.length === 1 ? "cartel" : "carteles"}:</p>
                <ul>{limitChanges.map((change: string) => <li key={change}>{change}</li>)}</ul>
              </>
            ) : (
              <p className="muted small">Los límites de los carteles no cambian.</p>
            ))}
            <div className="travel-settings-actions">
              <button type="button" className="button primary" disabled={step.isSaving} onClick={() => void save(step)}>
                {step.isSaving ? "Guardando…" : "Actualizar para todos"}
              </button>
              <button type="button" className="button" disabled={step.isSaving} onClick={cancel}>Cancelar</button>
            </div>
            {step.problem && <div className="status-line is-error" role="alert">{step.problem}</div>}
          </>
        )}
      </section>
    </div>
  );
}
