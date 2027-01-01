// The "Documento" tab of the "Reporte de comunicación" drawer (CommunicationDrawer.tsx): the "Reporte de tránsito" that
// is delivered at 16:45 and 17:30, filled in with what the map knows of the day and shown as the page that is sent.
// A click takes a row out or puts one in, the choices are lists, and "Word" and "PDF" download it.
//
// The rows are decided in src/dayReport/reportContent.ts and shared by every operator through useDayReport.ts: what one
// of them changes, the others see within seconds. The travel times are those of the "Tiempos" tab (?src=ttreport): now
// until the hour of the delivery, and from then on the ones of that hour.

import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import type { ControllerMarkHistory, ControllerMarks, DayReportEdit, LatitudeLongitude, WazeLineFeature } from "../../shared/types";
import { fetchApiText } from "../api";
import { saveFile } from "../busCameras/videoSnapshot";
import { useRevealOnOpen } from "../hooks/useRevealOnOpen";
import type { OmniaController } from "../controllers/useControllerStatus";
import {
  affectationChoices,
  affectationDetail,
  applyEdits,
  buildCandidates,
  clockLabel,
  currentDelivery,
  DELIVERIES,
  deliveryTime,
  eventPlaces,
  middleOfLine,
  worstJams,
  formatReportDate,
  isAffectationMissing,
  isDeliveryOpen,
  minutesByRoute,
  needsDirection,
  NO_OBSTRUCTION,
  OBSTRUCTION_SENTENCES,
  REASON_OPTIONS,
  reportFileName,
  towards,
  TRAVEL_ROUTES,
  type Delivery,
  type DeliveryName,
  type ReportCandidate,
  type ReportDocumentContent,
  type ReportRow,
  type RowSection,
  type SectionRows,
  type TravelRoute,
} from "../dayReport/reportContent";
import type { DayReport } from "../dayReport/useDayReport";
import { DIRECTION_OPTIONS, type ReportChoices } from "../events/eventReportRow";
import { knownLocation, lookUpLocation } from "../geocoding/streetLookup";
import { Icon } from "../icons";
import type { TrafficLightGroup } from "../trafficLights/useTrafficLightReports";
import { montevideoToday } from "../travelTimes/timeWindow";

const CLOCK_MILLISECONDS: number = 15000;
// How long a download waits for the latest travel times before it goes on with the ones on screen.
const DOWNLOAD_WAIT_MILLISECONDS: number = 15000;
const TRAVEL_TIMES_MILLISECONDS: number = 60000;

interface ReportDocumentProps {
  isShown: boolean;
  dayReport: DayReport;
  controllers: OmniaController[];
  controllerMarks: ControllerMarks;
  controllerMarkHistory: ControllerMarkHistory;
  trafficLightGroups: TrafficLightGroup[];
  // When each incident of the map ended, by row key (eventRowKey); null for the active ones.
  incidentEnds: Map<string, number | null>;
  // The congestions that the map has now.
  jams: WazeLineFeature[];
  onNotify: (message: string, isOk: boolean) => void;
}

// A text of the page that turns into a field under the mouse. It is sent when the operator leaves it, so what others
// change meanwhile does not interrupt the typing.
function EditableText({ value, label, isMultiline, className, placeholder, isFocused, onChange }: { value: string; label: string; isMultiline?: boolean; className?: string; placeholder?: string; isFocused?: boolean; onChange: (text: string) => void }): ReactElement {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = (): void => {
    if (draft !== null && draft.trim() !== value) onChange(draft.trim());
    setDraft(null);
  };
  const shared = {
    className,
    value: draft ?? value,
    placeholder,
    autoFocus: isFocused,
    "aria-label": label,
    title: "Clic para corregir",
    onChange: (change: { target: { value: string } }) => setDraft(change.target.value.replace(/\n/g, " ")),
    onBlur: finish,
    onKeyDown: (keyDown: { key: string; currentTarget: HTMLElement }) => keyDown.key === "Enter" && keyDown.currentTarget.blur(),
  };
  return isMultiline ? <textarea rows={1} {...shared} /> : <input type="text" {...shared} />;
}

const OTHER_REASON: string = "other";

// "Motivo" of a traffic light: one of the list, or "Otro" with a field below to write it.
function ReasonField({ value, label, onChange }: { value: string; label: string; onChange: (reason: string) => void }): ReactElement {
  const options: string[] = REASON_OPTIONS;
  // "Otro" was picked and nothing is written yet, so the value alone does not tell.
  const [isWriting, setIsWriting] = useState<boolean>(false);
  const isOther: boolean = value ? !options.includes(value) : isWriting;
  const pick = (choice: string): void => {
    setIsWriting(choice === OTHER_REASON);
    onChange(choice === OTHER_REASON ? "" : choice);
  };
  return (
    <>
      <select className={value ? "" : "is-missing"} value={isOther ? OTHER_REASON : value} aria-label={label} onChange={(change) => pick(change.target.value)}>
        <option value="">Elegir…</option>
        {options.map((option: string) => <option key={option} value={option}>{option}</option>)}
        <option value={OTHER_REASON}>Otro…</option>
      </select>
      {isOther && <EditableText isMultiline className="report-other-reason" value={value} label={`${label}, otro`} placeholder="Escribir el motivo" isFocused={isWriting} onChange={onChange} />}
    </>
  );
}

// "Afectación" of an accident: what it blocks and in which direction, read together as one sentence. They are the same two
// dropdowns as in the incident's detail on the map, and a change in either place reaches the other.
function AffectationField({ value, place, onChange }: { value: string; place: string; onChange: (detail: string) => void }): ReactElement {
  // A sentence the lists cannot make stays as one more choice until another is picked.
  const known: ReportChoices | undefined = affectationChoices(value);
  const choices: ReportChoices = known ?? { obstruction: value, direction: "" };
  return (
    <>
      <select className={choices.obstruction ? "" : "is-missing"} value={choices.obstruction} aria-label={`Afectación de ${place}`} onChange={(change) => onChange(affectationDetail({ ...choices, obstruction: change.target.value }))}>
        <option value="">Elegir…</option>
        {!known && <option value={value}>{value}</option>}
        {Object.entries(OBSTRUCTION_SENTENCES).map(([obstruction, sentence]: [string, string]) => <option key={obstruction} value={obstruction}>{sentence}</option>)}
      </select>
      {known && choices.obstruction !== NO_OBSTRUCTION && (
        <select className={!choices.direction && needsDirection(choices.obstruction) ? "is-missing" : ""} value={choices.direction} aria-label={`Dirección de ${place}`} onChange={(change) => onChange(affectationDetail({ ...choices, direction: change.target.value }))}>
          <option value="">Sin dirección</option>
          {DIRECTION_OPTIONS.map((direction: string) => <option key={direction} value={direction}>{towards(direction)}</option>)}
        </select>
      )}
    </>
  );
}

// Beside an offer whose incident is no longer in Waze. The rows of the document only have their text.
function EndedMark({ endedAt }: { endedAt: number | null }): ReactElement | null {
  return endedAt === null ? null : <span className="report-ended" title="Ya no está activo en Waze">Se retiró {clockLabel(endedAt)}</span>;
}

const SECTION_TITLES: Record<RowSection, { title: string; header: string[]; addLabel: string }> = {
  trafficLights: { title: "Semáforos Apagados", header: ["Cruce", "Motivo"], addLabel: "Agregar semáforo" },
  accidents: { title: "Siniestros De Tránsito", header: ["Cruce", "Afectación"], addLabel: "Agregar siniestro" },
  observations: { title: "Observaciones", header: ["Detalle"], addLabel: "Agregar observación" },
};
const SECTIONS: RowSection[] = ["trafficLights", "accidents", "observations"];

export function ReportDocument({ isShown, dayReport, controllers, controllerMarks, controllerMarkHistory, trafficLightGroups, incidentEnds, jams, onNotify }: ReportDocumentProps): ReactElement {
  const { report, errorMessage, changeRow } = dayReport;
  const [now, setNow] = useState<number>(() => Date.now());
  // Null follows the clock: the first delivery that can still be opened.
  const [pickedDelivery, setPickedDelivery] = useState<DeliveryName | null>(null);
  const [openSection, setOpenSection] = useState<RowSection | null>(null);
  const offersReference = useRevealOnOpen<HTMLDivElement>(openSection !== null);
  const [travelMinutes, setTravelMinutes] = useState<{ key: string; minutes: Map<string, string> } | null>(null);
  const [travelError, setTravelError] = useState<boolean>(false);
  const [preparing, setPreparing] = useState<"word" | "pdf" | null>(null);
  // Grows when the corners of an incident arrive, so the rows are built again with them.
  const [placesVersion, setPlacesVersion] = useState<number>(0);

  useEffect(() => {
    if (!isShown) return undefined;
    setNow(Date.now());
    const timer: number = window.setInterval(() => setNow(Date.now()), CLOCK_MILLISECONDS);
    return () => window.clearInterval(timer);
  }, [isShown]);

  const picked: Delivery | undefined = DELIVERIES.find((candidate: Delivery) => candidate.name === pickedDelivery && isDeliveryOpen(candidate, now));
  const delivery: Delivery = picked ?? currentDelivery(now);
  const isPastDeliveryTime: boolean = now >= deliveryTime(delivery, now);
  const today: string = montevideoToday(now);

  // The travel times: every minute until the hour of the delivery, then once more with the ones of that hour. A download
  // reads them again first. Null when they could not be read.
  const travelKey: string = `${today} ${delivery.name}`;
  const loadTravelMinutes = useCallback(async (): Promise<Map<string, string> | null> => {
    try {
      const minutes: Map<string, string> = minutesByRoute(JSON.parse(await fetchApiText("ttreport", isPastDeliveryTime ? { until: delivery.name } : {})));
      return minutes.size ? minutes : null;
    } catch {
      return null;
    }
  }, [isPastDeliveryTime, delivery.name]);
  useEffect(() => {
    if (!isShown) return undefined;
    let isCancelled: boolean = false;
    const load = async (): Promise<void> => {
      const minutes: Map<string, string> | null = await loadTravelMinutes();
      if (isCancelled) return;
      setTravelError(!minutes);
      if (!minutes) return;
      setTravelMinutes({ key: travelKey, minutes });
      if (isPastDeliveryTime && minutes.size === TRAVEL_ROUTES.length) window.clearInterval(timer);
    };
    const timer: number = window.setInterval(() => !document.hidden && void load(), TRAVEL_TIMES_MILLISECONDS);
    void load();
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [isShown, isPastDeliveryTime, loadTravelMinutes, travelKey]);

  const offeredJams: WazeLineFeature[] = useMemo(() => worstJams(jams), [jams]);
  const isOfferingJams: boolean = openSection === "observations";
  // The corners of every incident of the day, and of the congestions while their list is open, one after another; the
  // ones already known answer at once.
  const events = report?.events;
  useEffect(() => {
    if (!isShown || !events) return undefined;
    const places: Array<{ coordinates: LatitudeLongitude; street: string }> = [
      ...eventPlaces(events),
      ...(isOfferingJams ? offeredJams.map((line: WazeLineFeature) => ({ coordinates: middleOfLine(line), street: line.street })) : []),
    ];
    let isCancelled: boolean = false;
    void (async (): Promise<void> => {
      for (const { coordinates, street } of places) {
        if (isCancelled) return;
        if (knownLocation(coordinates, street)) continue;
        const isFound: boolean = await lookUpLocation(coordinates, street).then(() => true, () => false);
        if (isFound && !isCancelled) setPlacesVersion((version: number) => version + 1);
      }
    })();
    return () => {
      isCancelled = true;
    };
  }, [isShown, events, isOfferingJams, offeredJams]);

  const sections: Record<RowSection, SectionRows> | null = useMemo(() => {
    if (!report) return null;
    const candidates: ReportCandidate[] = buildCandidates(report, { controllers, marks: controllerMarks, markHistory: controllerMarkHistory, groups: trafficLightGroups }, offeredJams, knownLocation, incidentEnds, delivery, now);
    return Object.fromEntries(SECTIONS.map((section: RowSection) => [section, applyEdits(section, candidates, report.edits)])) as Record<RowSection, SectionRows>;
    // placesVersion: knownLocation answers more places each time it grows.
  }, [report, controllers, controllerMarks, controllerMarkHistory, trafficLightGroups, offeredJams, incidentEnds, delivery, now, placesVersion]);

  // Keys only take letters, digits and a few signs (saveDayReportEdit in apps-script/DayReport.gs).
  const minutesKey = (route: TravelRoute): string => `time:${delivery.name}:${route.code.replace(/ /g, "-")}`;
  const shownMinutes: Map<string, string> | null = travelMinutes?.key === travelKey ? travelMinutes.minutes : null;
  // What an operator typed wins over Acyclica.
  const typedMinutes = (route: TravelRoute): string | undefined => report?.edits[minutesKey(route)]?.detail;
  const minutesOf = (route: TravelRoute, minutes: Map<string, string> | null = shownMinutes): string => typedMinutes(route) ?? minutes?.get(route.code) ?? "";

  const rewriteRow = (section: RowSection, row: ReportRow, change: Partial<Pick<DayReportEdit, "place" | "detail">>): void => {
    const previous: DayReportEdit | undefined = report?.edits[row.key];
    changeRow(row.key, { state: previous?.state === "added" ? "added" : "edited", section, place: previous?.place, detail: previous?.detail, ...change });
  };
  const removeRow = (section: RowSection, row: ReportRow): void => changeRow(row.key, row.isCustom ? null : { state: "removed", section, detail: report?.edits[row.key]?.detail });
  // A row that goes in by itself only needs its "removed" forgotten, but not the "Afectación" someone chose, which the map
  // shows too. Any other keeps its text, in case the map forgets it.
  const addCandidate = (candidate: ReportCandidate): void => {
    const { key, section, place, detail } = candidate;
    if (!candidate.isIncluded) return changeRow(key, { state: "added", section, place, detail });
    const chosenDetail: string | undefined = report?.edits[key]?.detail;
    changeRow(key, chosenDetail === undefined ? null : { state: "edited", section, detail: chosenDetail });
  };
  const addOwnRow = (section: RowSection): void => {
    changeRow(`own:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, { state: "added", section, place: "", detail: "" });
    setOpenSection(null);
  };

  const download = async (kind: "word" | "pdf"): Promise<void> => {
    if (!sections) return;
    const pairsOf = (section: RowSection): Array<[string, string]> => sections[section].rows.filter((row: ReportRow) => row.place.trim()).map((row: ReportRow) => [row.place, row.detail]);
    setPreparing(kind);
    // Those of a past delivery no longer change, so with all of them on screen there is nothing to read again.
    const isSettled: boolean = isPastDeliveryTime && shownMinutes?.size === TRAVEL_ROUTES.length;
    const latestMinutes: Map<string, string> | null = isSettled
      ? shownMinutes
      : await Promise.race([loadTravelMinutes(), new Promise<null>((resolve) => window.setTimeout(() => resolve(null), DOWNLOAD_WAIT_MILLISECONDS))]);
    if (latestMinutes) {
      setTravelMinutes({ key: travelKey, minutes: latestMinutes });
      setTravelError(false);
    }
    const content: ReportDocumentContent = {
      date: formatReportDate(today),
      time: delivery.name,
      travelMinutes: TRAVEL_ROUTES.map((route: TravelRoute) => minutesOf(route, latestMinutes ?? shownMinutes) || "-"),
      trafficLights: pairsOf("trafficLights"),
      accidents: pairsOf("accidents"),
      observations: pairsOf("observations").map(([text]: [string, string]) => text),
    };
    try {
      const file: Blob = kind === "word" ? await (await import("../dayReport/reportWord")).buildReportWord(content) : await (await import("../dayReport/reportPdf")).buildReportPdf(content);
      saveFile(file, `${reportFileName(content)}.${kind === "word" ? "docx" : "pdf"}`);
      const kindLabel: string = kind === "word" ? "Word" : "PDF";
      if (latestMinutes) onNotify(`Reporte de las ${delivery.name} descargado en ${kindLabel}, con los últimos tiempos`, true);
      else onNotify(`Descargado en ${kindLabel}, pero no se pudieron actualizar los tiempos de viaje: revisalos`, false);
    } catch (error) {
      console.warn("[day report] download failed:", error);
      onNotify("No se pudo armar el archivo", false);
    } finally {
      setPreparing(null);
    }
  };

  const renderDetail = (section: "trafficLights" | "accidents", row: ReportRow): ReactElement => {
    if (section === "trafficLights") return <ReasonField value={row.detail} label={`Motivo de ${row.place}`} onChange={(reason: string) => rewriteRow(section, row, { detail: reason })} />;
    return <AffectationField value={row.detail} place={row.place} onChange={(detail: string) => rewriteRow(section, row, { detail })} />;
  };

  const renderSection = (section: RowSection, { rows, offered }: SectionRows): ReactElement => {
    const { title, header, addLabel } = SECTION_TITLES[section];
    const isAdding: boolean = openSection === section;
    return (
      <section key={section}>
        <h4>{title}</h4>
        <table>
          <colgroup>
            {header.map((name: string) => <col key={name} />)}
            <col style={{ width: 34 }} />
          </colgroup>
          <thead>
            <tr>
              {header.map((name: string) => <th key={name}>{name}</th>)}
              <th className="report-remove-column" aria-label="Quitar" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                {header.map((name: string) => <td key={name} className="is-centered">-</td>)}
                <td className="report-remove-column" />
              </tr>
            )}
            {rows.map((row: ReportRow) => (
              <tr key={row.key}>
                <td>
                  <EditableText isMultiline value={row.place} label={header[0]} onChange={(text: string) => rewriteRow(section, row, { place: text })} />
                </td>
                {section !== "observations" && <td>{renderDetail(section, row)}</td>}
                <td className="report-remove-column">
                  <button type="button" className="report-remove" onClick={() => removeRow(section, row)} title="Quitar del reporte" aria-label={`Quitar ${row.place || "la fila"}`}>
                    <Icon name="x" size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className="report-add" aria-expanded={isAdding} onClick={() => setOpenSection(isAdding ? null : section)}>
          <Icon name={isAdding ? "chevron-down" : "chevron-right"} size={16} />
          <span>{addLabel}{offered.length ? ` · ${offered.length}` : ""}</span>
        </button>
        {isAdding && (
          <div className="report-offers" ref={offersReference}>
            {offered.map((candidate: ReportCandidate) => (
              <button key={candidate.key} type="button" className="report-offer" onClick={() => addCandidate(candidate)}>
                <Icon name="plus" size={16} />
                <span>{candidate.place}<small><EndedMark endedAt={candidate.endedAt} />{candidate.source}</small></span>
              </button>
            ))}
            <button type="button" className="report-offer" onClick={() => addOwnRow(section)}>
              <Icon name="plus" size={16} />
              <span>Escribir otro<small>{offered.length ? "Algo que no está en la lista" : "No hay nada más de hoy en el mapa"}</small></span>
            </button>
          </div>
        )}
      </section>
    );
  };

  const missingDetails: number = sections
    ? sections.trafficLights.rows.filter((row: ReportRow) => !row.detail).length + sections.accidents.rows.filter((row: ReportRow) => isAffectationMissing(row.detail)).length
    : 0;
  const status: string = errorMessage
    ? `No se pudo cargar el reporte: ${errorMessage}`
    : !report
      ? "Cargando…"
      : [
          isPastDeliveryTime ? `Con los datos hasta las ${delivery.name}` : `Se actualiza solo hasta las ${delivery.name} · ${clockLabel(report.serverTime)}`,
          travelError ? "faltan tiempos de viaje" : "",
          missingDetails ? `falta elegir ${missingDetails === 1 ? "1 motivo o afectación" : `${missingDetails} motivos o afectaciones`}` : "",
        ].filter(Boolean).join(" · ");

  return (
    <>
      <div className="travel-head">
        <div className="report-toolbar">
          <div className="segmented" role="group" aria-label="Entrega">
            {DELIVERIES.map((candidate: Delivery) => {
              const isOpen: boolean = isDeliveryOpen(candidate, now);
              return (
                <button key={candidate.name} type="button" className={candidate === delivery ? "is-on" : ""} aria-pressed={candidate === delivery} disabled={!isOpen} title={isOpen ? `Entrega de las ${candidate.name}` : "Estuvo disponible hasta las 17:00"} onClick={() => setPickedDelivery(candidate.name)}>
                  {candidate.name}
                </button>
              );
            })}
          </div>
          <span className="grow" style={{ flex: 1 }} />
          <button type="button" className="button primary" onClick={() => void download("word")} disabled={!sections || preparing !== null}>
            <Icon name="download" size={14} /> Word
          </button>
          <button type="button" className="button" onClick={() => void download("pdf")} disabled={!sections || preparing !== null}>
            <Icon name="download" size={14} /> PDF
          </button>
        </div>
        <p className="report-times-note">
          <Icon name="refresh-cw" size={14} />
          <span>Los tiempos de viaje se cargan solos. Al descargar, el documento toma los últimos{isPastDeliveryTime ? ` hasta las ${delivery.name}` : ""}.</span>
        </p>
        <div className={`status-line ${errorMessage ? "is-error" : report ? "is-ok" : ""}`}>{status}</div>
      </div>
      <div className="report-scroll">
        {report && sections && (
          <article className="report-page" aria-label="Reporte de tránsito">
            <h3>Reporte De Tránsito</h3>
            <table>
              <thead><tr><th>Fecha</th><th>Hora</th></tr></thead>
              <tbody><tr><td className="is-centered">{formatReportDate(today)}</td><td className="is-centered">{delivery.name}</td></tr></tbody>
            </table>
            <h4>Tiempos De Viaje</h4>
            <table>
              <colgroup><col style={{ width: "13%" }} /><col style={{ width: "28%" }} /><col style={{ width: "20%" }} /><col style={{ width: "25%" }} /><col style={{ width: "14%" }} /></colgroup>
              <thead><tr><th aria-label="Dirección" /><th>Vía</th><th>Desde</th><th>Hacia</th><th>Tiempo<small className="report-automatic"><Icon name="refresh-cw" size={10} /> Automático</small></th></tr></thead>
              <tbody>
                {TRAVEL_ROUTES.map((route: TravelRoute, index: number) => (
                  <tr key={route.code}>
                    {TRAVEL_ROUTES[index - 1]?.direction !== route.direction && (
                      <td className="report-direction" rowSpan={TRAVEL_ROUTES.filter((other: TravelRoute) => other.direction === route.direction).length}>{route.direction}</td>
                    )}
                    <td>{route.road}</td>
                    <td>{route.from}</td>
                    <td>{route.to}</td>
                    <td>
                      {/* Emptied by hand, it goes back to the value of Acyclica. The marks here are not in the files. */}
                      <EditableText className="report-minutes" value={minutesOf(route) || "-"} label={`Minutos de ${route.road}`} onChange={(text: string) => changeRow(minutesKey(route), text ? { state: "edited", section: "travelTimes", detail: text } : null)} />
                      {typedMinutes(route) !== undefined && <button type="button" className="report-typed" title="Lo escribió un operador. Tocá para volver al automático" onClick={() => changeRow(minutesKey(route), null)}>Usar automático</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {SECTIONS.map((section: RowSection) => renderSection(section, sections[section]))}
          </article>
        )}
      </div>
    </>
  );
}
