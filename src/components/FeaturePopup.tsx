// Content of the single map popup. src/App.tsx builds the right variant for the current
// MapSelection and src/map/MapView.tsx renders it inside the Leaflet popup through a portal.
//
// For accidents and stopped vehicles the popup shows two shared actions, "Visto" (found on camera)
// and "No ubicable" (cannot be found). Clicking one calls `onReview`, which App forwards to the
// backend through useSharedState; the backend stores who did it while the event is in Waze and every user sees it on their next poll (about 5 s).
// The popup also lists who opened the event ("Abierto por"); App records the opening through useSharedState.sendView.

import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import type { ControllerMark, ControllerMarkState, DayReportEdit, EventViewer, LatitudeLongitude, PastControllerMark, PriorityEventKind, ReviewStatus, TrackedEvent, WazeAlertFeature, WazeLineFeature } from "../../shared/types";
import { incidentKindLabel, otherIncidentKind } from "../waze/incidentKind";
import type { CameraFeature } from "../map/parseKml";
import type { ResolvedPlace } from "../geocoding/ideUruguay";
import type { ViaPublicaWork } from "../viaPublica/viaPublica";
import { findCameraLink } from "../map/cameraLink";
import { CAMERA_COLOR, SENSOR_COLORS, type PinRingState } from "../map/mapLayers";
import type { AcyclicaSensor } from "../sensors/useSensorStatus";
import type { OmniaController } from "../controllers/useControllerStatus";
import { CONTROLLER_MARK_LABELS } from "../controllers/controllerMarks";
import { controllerStatusColor, controllerStatusTextColor } from "../map/mapLayers";
import { knownLocation, lookUpLocation, type StreetLocation } from "../geocoding/streetLookup";
import { useRevealOnOpen } from "../hooks/useRevealOnOpen";
import { Icon } from "../icons";
import { OWN_POINT_COLOR, OWN_POINT_ICON, type OwnPoint } from "../busCameras/ownPoints";
import { copyPlainText, describeEvent, firstNameOf, formatClockTime, formatTimeAgo } from "../format";
import { DIRECTION_OPTIONS, LANE_OBSTRUCTIONS, OBSTRUCTION_OPTIONS, buildEventReportRow, defaultReportChoices, type ReportChoices, type ReportSource } from "../events/eventReportRow";
import { buildIncidentText } from "../events/incidentText";
import { wazeAlertKind } from "../waze/wazeKinds";
import { CLOSED_STREET_PRESETS, CRASH_PRESETS, SLOW_TRAFFIC_PRESETS, TRAFFIC_LIGHT_PRESETS, publishOnX, type PostValues, type XPreset } from "../social/xPost";
import { affectationChoices, affectationDetail, eventRowKey, laneSentence } from "../dayReport/reportContent";
import type { ReportEditing } from "../dayReport/useDayReport";
import { PostMenuList } from "./PostMenuList";
import type { TrafficLightMarkState } from "../trafficLights/resolution";
import type { TrafficLightGroup, TrafficLightReport, TrafficLightStatusKind } from "../trafficLights/useTrafficLightReports";
import { TRAFFIC_LIGHT_COLORS } from "../map/mapLayers";
import type { TrafficLightSources } from "../trafficLights/incidentSources";
import type { MapSelection } from "../map/MapView";
import { fetchTransportRoutes, transportInfoUrlForPoint, type TransportHit, type TransportRoute } from "../transport/transportLines";
import type { ServiceContacts, ServiceDirectory } from "../controllers/serviceNumbers";
import { controllerWebAddresses, findWorkingControllerWeb } from "../controllers/controllerWeb";
import { openControllerWebWindow, type ControllerWebWindow } from "../controllers/controllerWebWindow";
import { recordControllerWebResult, useControllerWebState, type ControllerWebState } from "../controllers/controllerWebStatus";
import { MINIMUM_CONNECTOR_VERSION, connectorState } from "../connector/extensionConnector";

// The street and its two cross streets for a point on the map (src/geocoding/streetLookup.ts). It is the same
// shared lookup "Copiar fila", "Copiar información" and the preload of new events use, so a preloaded event shows
// its corners on the first paint. Until it answers, or when it fails, the street is `fallbackStreet` (Waze's name)
// and the corners are empty; `isLoading` says the answer is still coming. AlertPopup, LinePopup and SensorPopup use it.
interface StreetLocationState {
  location: StreetLocation;
  isLoading: boolean;
}

function useStreetLocation(coordinates: LatitudeLongitude | undefined, fallbackStreet: string): StreetLocationState {
  const latitude: number | undefined = coordinates?.[0];
  const longitude: number | undefined = coordinates?.[1];
  const known: StreetLocation | null = latitude === undefined || longitude === undefined ? null : knownLocation([latitude, longitude], fallbackStreet);
  const [answer, setAnswer] = useState<{ key: string; location: StreetLocation | null } | null>(null);
  const key: string = `${latitude},${longitude}|${fallbackStreet}`;
  useEffect(() => {
    if (latitude === undefined || longitude === undefined || known) return;
    let isCancelled: boolean = false;
    lookUpLocation([latitude, longitude], fallbackStreet)
      .then((location: StreetLocation) => {
        if (!isCancelled) setAnswer({ key, location });
      })
      .catch(() => {
        if (!isCancelled) setAnswer({ key, location: null });
      });
    return () => {
      isCancelled = true;
    };
    // Only a new place needs a new lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const fallback: StreetLocation = { streetName: fallbackStreet, crossStreetBefore: "", crossStreetAfter: "" };
  if (known) return { location: known, isLoading: false };
  if (answer?.key === key) return { location: answer.location ?? fallback, isLoading: false };
  return { location: fallback, isLoading: latitude !== undefined };
}

// The corners under the title: "entre Rivera y Soca", or "esquina Rivera" right at one. The line is always there, also
// while the lookup runs and when nothing was found, so the drawer does not jump when the answer arrives.
function cornersSubtitle({ location, isLoading }: StreetLocationState): string {
  if (isLoading) return "Buscando esquinas…";
  const text: string = crossStreetsText(location);
  return text ? (text.startsWith("esquina") ? text : `entre ${text}`) : "Esquinas sin dato";
}

function crossStreetsText(location: StreetLocation): string {
  if (location.crossStreetBefore && location.crossStreetAfter) return `${location.crossStreetBefore} y ${location.crossStreetAfter}`;
  return location.crossStreetBefore ? `esquina ${location.crossStreetBefore}` : "";
}

// "Montevideo" is where almost everything happens, so the city is only shown when it is somewhere else.
function cityIfNotMontevideo(city: string): string {
  return /^montevideo$/i.test(city.trim()) ? "" : city;
}

interface CopyRowButtonProps {
  source: ReportSource;
  // The dropdowns of reportChoiceRows, copied as "Tipo de obstrucción" and "Dirección".
  choices: ReportChoices;
  operatorFirstName: string;
  onNotify: (message: string, isOk: boolean) => void;
}

// The popup's "Dirección" and "Tipo de obstrucción", preset from Waze (defaultReportChoices) and reset whenever
// another event is opened. AlertPopup and LinePopup show them as detail rows (reportChoiceRows) and hand them to "Copiar fila".
function useReportChoices(source: ReportSource, identifier: string): [ReportChoices, (change: Partial<ReportChoices>) => void] {
  const [choices, setChoices] = useState<ReportChoices>(() => defaultReportChoices(source));
  useEffect(() => {
    setChoices(defaultReportChoices(source));
    // Only a different event resets the picks; feed refreshes of the same event keep what the operator chose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identifier]);
  return [choices, (change: Partial<ReportChoices>) => setChoices((previous: ReportChoices) => ({ ...previous, ...change }))];
}

// The same choices for an accident, shared by every operator and with "Afectación" in the "Reporte de tránsito" document
// (src/components/ReportDocument.tsx): both read and write the row's `detail`. Until someone picks, each shows Waze's
// preset. `rowKeys` are the rows of the incident's reports and `ownKey` the one of the report on screen; without
// `isShared` (stopped vehicles, plain reports) the choices stay in this popup.
function useSharedReportChoices(source: ReportSource, identifier: string, isShared: boolean, rowKeys: string[], ownKey: string, reportEditing: ReportEditing, onNotify: (message: string, isOk: boolean) => void): [ReportChoices, (change: Partial<ReportChoices>) => void] {
  const [ownChoices, changeOwnChoices] = useReportChoices(source, identifier);
  if (!isShared) return [ownChoices, changeOwnChoices];
  const key: string = rowKeys.find((rowKey: string) => reportEditing.edits[rowKey]) ?? ownKey;
  const edit: DayReportEdit | undefined = reportEditing.edits[key];
  const picked: ReportChoices | undefined = edit?.detail === undefined ? undefined : affectationChoices(edit.detail);
  const choices: ReportChoices = picked ? { obstruction: picked.obstruction || ownChoices.obstruction, direction: picked.direction } : ownChoices;
  const change = (changed: Partial<ReportChoices>): void => {
    changeOwnChoices({ ...choices, ...changed });
    if (!reportEditing.isLoaded) return onNotify("El cambio quedó solo en esta pantalla: todavía no se pudo leer el reporte", false);
    // "edited" does not put the accident in the document; one that was added or removed stays so.
    reportEditing.changeRow(key, { state: edit?.state ?? "edited", section: "accidents", place: edit?.section === "accidents" ? edit.place : undefined, detail: affectationDetail({ ...choices, ...changed }) });
  };
  return [choices, change];
}

// "Dirección" and "Tipo de obstrucción" as two rows of the detail table, each with a small dropdown holding the
// incident sheet's options. "Dirección" can be left as "Sin dato" when Waze gave none.
// With `hasLaneRow` (accidents and stopped vehicles) "Carril" has a third row with how many, in place of the sheet's
// "Dos carriles" in the list; the choice stays in the sheet's words for "Copiar fila" and the report.
function reportChoiceRows(choices: ReportChoices, onChange: (change: Partial<ReportChoices>) => void, hasLaneRow: boolean = false): Array<[string, ReactNode]> {
  const isLaneShown: boolean = hasLaneRow && LANE_OBSTRUCTIONS.includes(choices.obstruction);
  const [oneLane, twoLanes] = LANE_OBSTRUCTIONS;
  const obstruction: string = isLaneShown ? oneLane : choices.obstruction;
  const options: string[] = OBSTRUCTION_OPTIONS.filter((option: string) => !hasLaneRow || option !== twoLanes);
  return [
    [
      "Dirección",
      <select key="direction" className="select-input row-select" aria-label="Dirección" value={choices.direction} onChange={(changeEvent) => onChange({ direction: changeEvent.target.value })}>
        <option value="">Sin dato</option>
        {DIRECTION_OPTIONS.map((option: string) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>,
    ],
    [
      "Obstrucción",
      <select key="obstruction" className="select-input row-select" aria-label="Tipo de obstrucción" value={obstruction} onChange={(changeEvent) => onChange({ obstruction: changeEvent.target.value })}>
        {/* "Sin afectación" is only a choice of the report, and shows here when it was picked there. */}
        {[...options, ...(options.includes(obstruction) ? [] : [obstruction])].map((option: string) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>,
    ],
    [
      "Carriles",
      isLaneShown && (
        <select key="lanes" className="select-input row-select" aria-label="Carriles obstruidos" value={choices.obstruction} onChange={(changeEvent) => onChange({ obstruction: changeEvent.target.value })}>
          <option value={oneLane}>1 carril</option>
          <option value={twoLanes}>2 carriles</option>
        </select>
      ),
    ],
  ];
}

// "Copiar fila": copies the event as one row of the incident sheet (src/events/eventReportRow.ts builds it).
// The street and corners are looked up when clicked, so the button says so while it waits.
function CopyRowButton({ source, choices, operatorFirstName, onNotify }: CopyRowButtonProps): ReactElement {
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const copyRow = async (): Promise<void> => {
    setIsBusy(true);
    try {
      const row: string[] = await buildEventReportRow(source, operatorFirstName, choices);
      const isCopied: boolean = await copyPlainText(row.join("\t"));
      const farCorner: string = row[4] === "-" ? "" : row[4];
      const corners: string = row[3] && farCorner ? ` entre ${row[3]} y ${farCorner}` : row[3] ? ` esquina ${row[3]}` : "";
      onNotify(isCopied ? `Fila copiada: ${row[2]}${corners}` : "No se pudo copiar", isCopied);
    } finally {
      setIsBusy(false);
    }
  };
  return (
    <button className="button" onClick={() => void copyRow()} disabled={isBusy} title="Copia la fila para pegar en la planilla de incidentes">
      {/* The label never changes, so the buttons keep their size and place while the corners are looked up. */}
      <Icon name={isBusy ? "refresh-cw" : "table"} size={14} className={isBusy ? "is-spinning" : ""} /> Copiar fila
    </button>
  );
}

interface PopupHeaderProps {
  iconName: string;
  color: string;
  title: string;
  eyebrow: string;
  // Ring around the badge, the same states as the map pin (see PinRingState in src/map/mapLayers.ts).
  ringState?: PinRingState;
  // Extra class on the badge, e.g. "is-sensor" to draw it as a diamond like the sensor pin.
  badgeClass?: string;
  // Under the title, what places it better: "entre Rivera y Soca".
  subtitle?: string;
  // At the right end, across from the badge: what the other drivers say (DriversScore).
  aside?: ReactNode;
}

// Every variant of the popup keeps the same order: PopupHeader (the type and the place, which nothing below repeats),
// NoticeRow (the colored notices), DetailTable, sections, and PopupFooter with all the buttons.

// Round badge plus the type, the place and its corners.
function PopupHeader({ iconName, color, title, eyebrow, ringState = null, badgeClass = "", subtitle = "", aside }: PopupHeaderProps): ReactElement {
  const ringClass: string =
    ringState === "confirmed" ? "is-confirmed" : ringState === "not_found" ? "is-not-found" : ringState === "viewed" ? "is-viewed" : "";
  return (
    <div className="popup-head">
      <span className={`event-badge ${ringClass} ${badgeClass}`} style={{ ["--pin-color" as string]: color }}>
        <Icon name={iconName} size={16} strokeWidth={2} />
      </span>
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <div className="popup-title">{title}</div>
        {subtitle && <div className="popup-subtitle">{subtitle}</div>}
      </div>
      {aside}
    </div>
  );
}

// The thumbs up of a Waze report. The feed sends "nThumbsUp" as 0 for every report, so the number is Waze's "confidence",
// its score from 0 to 10 for the reactions of other drivers. A real count shows under the mouse if Waze ever sends one.
function DriversScore({ alert, wazeFetchedAt }: { alert: WazeAlertFeature; wazeFetchedAt: number | null }): ReactElement {
  const { confidence, thumbsUpCount } = alert;
  const explanation: string = [
    `Apoyo de otros conductores según Waze: ${confidence} de 10`,
    thumbsUpCount > 0 ? `${thumbsUpCount} ${thumbsUpCount === 1 ? "confirmación" : "confirmaciones"}` : "",
    wazeFetchedAt ? `actualizado ${formatTimeAgo(wazeFetchedAt)}` : "",
  ].filter(Boolean).join(" · ");
  return (
    <span className="drivers-score" role="img" aria-label={explanation} title={explanation}>
      <Icon name="thumbs-up" size={18} /> {confidence}
    </span>
  );
}

// The buttons of a popup, all of them and always at the bottom: two equal columns, the last one alone takes both.
function PopupFooter({ children }: { children: ReactNode }): ReactElement {
  return <div className="popup-actions is-pinned">{children}</div>;
}

// Copies the name of what is open ("Copiar nombre"), or a camera's web address.
function CopyTextButton({ text, label = "Copiar nombre", onCopied }: { text: string; label?: string; onCopied: (message: string, isOk: boolean) => void }): ReactElement {
  const copy = async (): Promise<void> => {
    const isCopied: boolean = await copyPlainText(text);
    onCopied(isCopied ? `Copiado: ${text}` : "No se pudo copiar", isCopied);
  };
  return (
    <button type="button" className="button" title={text} onClick={() => void copy()}>
      <Icon name="copy" size={14} /> {label}
    </button>
  );
}

// The colours of the notices: what each one means is the same in every popup.
const NOTICE_COLORS = {
  good: "#16a34a",
  bad: "#db2424",
  warning: "#d97706",
  optional: "#ea580c",
  opened: "#4aa8e8",
  ended: "#287c8a",
  neutral: "#8a8a8a",
} as const;

// One colored notice. In a row with others it is a small tile; alone it is a line across the popup.
interface NoticeTile {
  iconName: string;
  color: string;
  value: string;
  detail?: ReactNode;
  // Who did it and when, in full, for the mouse: the tiles are narrow.
  title?: string;
  actions?: Array<{ label: string; title: string; isDisabled?: boolean; onClick: () => void }>;
}

// The colored notices of a popup, side by side in a single row.
function NoticeRow({ tiles }: { tiles: Array<NoticeTile | null> }): ReactElement | null {
  const shown: NoticeTile[] = tiles.filter((tile: NoticeTile | null): tile is NoticeTile => tile !== null);
  if (!shown.length) return null;
  return (
    <div className={`notice-row ${shown.length === 1 ? "is-single" : ""}`}>
      {shown.map((tile: NoticeTile) => (
        <div key={`${tile.iconName} ${tile.value}`} className="notice" style={{ ["--notice-color" as string]: tile.color }} title={tile.title}>
          <Icon name={tile.iconName} size={14} />
          <strong>{tile.value}</strong>
          {tile.detail && <span className="notice-detail">{tile.detail}</span>}
          {tile.actions && (
            <span className="notice-actions">
              {tile.actions.map(({ label, title, isDisabled, onClick }) => (
                // The second click of a double click would undo the first at once.
                <button key={label} type="button" className="text-link" title={title} aria-label={title} disabled={isDisabled} onClick={(clickEvent) => clickEvent.detail <= 1 && onClick()}>
                  {label}
                </button>
              ))}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

// A notice whose text needs the whole width, under the row.
function NoticeLine({ iconName, color, children }: { iconName: string; color: string; children: ReactNode }): ReactElement {
  return (
    <div className="notice-line" role="status" style={{ ["--notice-color" as string]: color }}>
      <Icon name={iconName} size={15} />
      <span className="grow">{children}</span>
    </div>
  );
}

function OfflineNotice(): ReactElement {
  return <NoticeLine iconName="wifi-off" color={NOTICE_COLORS.bad}>Sin conexión con el servidor.</NoticeLine>;
}

// Two-column label/value table that skips empty values.
function DetailTable({ rows }: { rows: Array<[string, ReactNode]> }): ReactElement | null {
  const filledRows: Array<[string, ReactNode]> = rows.filter(([, value]) => value !== "" && value !== "0" && value !== null && value !== false);
  if (!filledRows.length) return null;
  return (
    <table className="popup-table">
      <tbody>
        {filledRows.map(([label, value]) => (
          <tr key={label}>
            <td>{label}</td>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---- The shared states of an accident or stopped vehicle ----
// One notice ("Estado") says who did it and when, and one StateButton per mark turns into "Deshacer" where it is.

type MarkName = "confirmed" | "not_found" | "retired";

// `label` is the state in the notice; `action` is what the button does.
const MARKS: Record<MarkName, { label: string; action: string; iconName: string; color: string }> = {
  confirmed: { label: "Visto", action: "Visto", iconName: "eye", color: NOTICE_COLORS.good },
  not_found: { label: "No ubicable", action: "No ubicable", iconName: "eye-off", color: NOTICE_COLORS.bad },
  retired: { label: "Retirado", action: "Marcar como retirado", iconName: "check", color: NOTICE_COLORS.ended },
};

interface StateButtonProps {
  mark: MarkName;
  isMarked: boolean;
  isDisabled: boolean;
  onToggle: () => void;
}

function StateButton({ mark, isMarked, isDisabled, onToggle }: StateButtonProps): ReactElement {
  const { label, action, iconName } = MARKS[mark];
  return (
    <button
      type="button"
      className={`button state-button is-${mark}`}
      disabled={isDisabled}
      title={isMarked ? `Quitar la marca “${label}” para todos` : `${action} para todos`}
      // The second click of a double click would take the mark back at once.
      onClick={(clickEvent) => clickEvent.detail <= 1 && onToggle()}
    >
      <Icon name={isMarked ? "undo" : iconName} size={14} /> {isMarked ? "Deshacer" : action}
    </button>
  );
}

// The last thing that happened to the incident: "Abierto", then "Visto" or
// "No ubicable", then "Retirado". When it ended does not matter to the operators, so that one has no time.
function stateTile(trackedEvent: TrackedEvent): NoticeTile {
  const { review, viewers = [], solvedBy } = trackedEvent;
  if (!trackedEvent.isActive) return { iconName: MARKS.retired.iconName, color: MARKS.retired.color, value: MARKS.retired.label, title: solvedBy ? `Retirado por ${solvedBy}` : "Retirado de Waze" };
  const people: Array<{ userName: string; at: number }> = review
    ? [{ userName: review.reviewerName, at: review.reviewedAt }]
    : viewers.map((viewer: EventViewer) => ({ userName: viewer.userName, at: viewer.viewedAt }));
  const value: string = review ? MARKS[review.status].label : people.length ? "Abierto" : "Pendiente";
  return {
    iconName: review ? MARKS[review.status].iconName : "eye",
    color: review ? MARKS[review.status].color : people.length ? NOTICE_COLORS.opened : NOTICE_COLORS.warning,
    value,
    title: people.length ? `${value} por ${people.map(({ userName, at }) => `${userName} ${formatClockTime(at)}`).join(", ")}` : undefined,
  };
}

interface ReviewButtonsProps {
  trackedEvent: TrackedEvent | undefined;
  isOnline: boolean;
  onReview: (eventIdentifier: string, status: ReviewStatus | null) => void;
}

// "Visto" and "No ubicable". The other one changes the mark. Both are in their place, off, while the
// shared state loads and on an incident marked "Retirado".
function ReviewButtons({ trackedEvent, isOnline, onReview }: ReviewButtonsProps): ReactElement {
  const isRetired: boolean = Boolean(trackedEvent && !trackedEvent.isActive && trackedEvent.solvedBy);
  const renderButton = (status: ReviewStatus): ReactElement => {
    const isMarked: boolean = !isRetired && trackedEvent?.review?.status === status;
    return <StateButton mark={status} isMarked={isMarked} isDisabled={!trackedEvent || !isOnline || isRetired} onToggle={() => trackedEvent && onReview(trackedEvent.identifier, isMarked ? null : status)} />;
  };
  return (
    <>
      {renderButton("confirmed")}
      {renderButton("not_found")}
    </>
  );
}

// A street work from "Actividad en vía pública" next to a stopped vehicle: the vehicle may be part of it.
export interface NearbyWork {
  work: ViaPublicaWork;
  distanceMeters: number;
}

interface AlertPopupProps {
  // The buses on their way to the incident (src/components/ApproachingBusList.tsx), below everything else.
  busList?: ReactNode;
  alert: WazeAlertFeature | undefined;
  trackedEvent: TrackedEvent | undefined;
  isOnline: boolean;
  onReview: (eventIdentifier: string, status: ReviewStatus | null) => void;
  // "Retirado" (and its "Deshacer") of an accident or stopped vehicle, for everyone.
  onSolve: (trackedEvent: TrackedEvent, isSolved: boolean) => void;
  // "Cambiar a accidente" / "Cambiar a vehículo detenido", for everyone.
  onChangeKind: (trackedEvent: TrackedEvent, kind: PriorityEventKind) => void;
  // It was just published on X with the button: saves the mark for everyone.
  onPosted: (trackedEvent: TrackedEvent) => void;
  operatorFirstName: string;
  onNotify: (message: string, isOk: boolean) => void;
  // Set by App when a work of the "vía pública" list is close to this report.
  nearbyWork?: NearbyWork | null;
  onOpenWork?: (work: ViaPublicaWork) => void;
  // When the Waze feed behind this report was last fetched, so the confirmation count shows how recent it is.
  wazeFetchedAt?: number | null;
  // Waze has a police report next to this one (src/social/policeNearby.ts): "Publicar en X" adds the police line.
  hasPoliceNearby?: boolean;
  // For a "Semáforo con falla": the sheet report and Omnia controller at the same corner (incidentSources.ts).
  trafficLightSources?: TrafficLightSources | null;
  onOpenSource?: (selection: MapSelection) => void;
  // For a "Semáforo con falla": removes it, and the other Waze faults of the same corner, from everyone's map.
  onRemoveWazeFaults?: (identifiers: string[]) => void;
  // "Reubicar" (App.tsx): the point being dragged, if it is this event's, and what the buttons do.
  relocation?: { identifier: string; coordinates: LatitudeLongitude } | null;
  onStartRelocation?: (identifier: string, coordinates: LatitudeLongitude) => void;
  onSaveRelocation?: () => void;
  onCancelRelocation?: () => void;
  onResetRelocation?: (identifier: string) => void;
  reportEditing: ReportEditing;
}

// "Punto": where the incident is. "Reubicar" lets the operator drag its pin to where it really is (the map shows a draggable
// pin), for everyone, and later reports near it join the same incident. A corrected point can go back to Waze's.
function pointTile(trackedEvent: TrackedEvent, onStart?: (identifier: string, coordinates: LatitudeLongitude) => void, onReset?: (identifier: string) => void): NoticeTile {
  const isCorrected: boolean = Boolean(trackedEvent.validatedCoordinates);
  return {
    iconName: "map-pin",
    color: NOTICE_COLORS.neutral,
    value: isCorrected ? "Corregido" : "Punto Waze",
    title: isCorrected ? `Corregido por ${trackedEvent.validatedBy ?? ""} ${trackedEvent.validatedAt ? formatClockTime(trackedEvent.validatedAt) : ""}` : undefined,
    actions: [
      { label: "Reubicar", title: "¿El punto del incidente es incorrecto? Reubicar", onClick: () => onStart?.(trackedEvent.identifier, trackedEvent.coordinates) },
      ...(isCorrected ? [{ label: "Volver", title: "Volver a la ubicación de Waze", onClick: () => onReset?.(trackedEvent.identifier) }] : []),
    ],
  };
}

// "Tipo": the operator changes an accident to a stopped vehicle, or the other way round, for everyone.
function kindTile(trackedEvent: TrackedEvent, isOnline: boolean, onChangeKind: (trackedEvent: TrackedEvent, kind: PriorityEventKind) => void): NoticeTile {
  const { kind, wazeKind, correctedBy, correctedAt } = trackedEvent;
  const newKind: PriorityEventKind = otherIncidentKind(kind);
  return {
    iconName: trackedEvent.iconName,
    color: NOTICE_COLORS.neutral,
    value: incidentKindLabel(kind),
    title: wazeKind ? `Cambiado por ${correctedBy ?? ""} ${correctedAt ? formatClockTime(correctedAt) : ""}` : undefined,
    actions: [{ label: "Cambiar", title: `Cambiar a ${incidentKindLabel(newKind).toLowerCase()}, para todos`, isDisabled: !isOnline, onClick: () => onChangeKind(trackedEvent, newKind) }],
  };
}

// "Posible evento previsto": a permitted work, closure or parking reservation right where a vehicle stopped
// or a street or lane is closed. Only those two kinds of report get it (App.tsx skips every other one).
function NearbyWorkNote({ nearbyWork, onOpenWork }: { nearbyWork: NearbyWork; onOpenWork?: (work: ViaPublicaWork) => void }): ReactElement {
  const { work, distanceMeters } = nearbyWork;
  return (
    <button className="expected-event" onClick={() => onOpenWork?.(work)} title="Ver la actividad en vía pública">
      <Icon name="construction" size={16} />
      <span>
        <strong>Posible evento previsto</strong> · {work.kindLabel} a {Math.round(distanceMeters)} m
        <span className="small muted"> {[work.companyName, work.reasonLabel, work.dateText].filter(Boolean).join(" · ")}</span>
      </span>
    </button>
  );
}

// A Waze report. Priority reports (accident, stopped vehicle) also get the shared review block.
// `alert` is undefined when the popup was opened from the history for an event that already left the feed.
export function AlertPopup({ alert, trackedEvent, isOnline, onReview, onSolve, onChangeKind, onPosted, operatorFirstName, onNotify, nearbyWork, onOpenWork, wazeFetchedAt = null, hasPoliceNearby = false, trafficLightSources = null, onOpenSource, onRemoveWazeFaults, relocation, onStartRelocation, onSaveRelocation, onCancelRelocation, onResetRelocation, busList, reportEditing }: AlertPopupProps): ReactElement | null {
  const source = alert ?? trackedEvent;
  const streetLookup: StreetLocationState = useStreetLocation(source?.coordinates, source?.street ?? "");
  const location: StreetLocation = streetLookup.location;
  const isCrash: boolean = (alert?.priorityKind ?? trackedEvent?.kind) === "accident";
  const rowKeys: string[] = (trackedEvent?.incidentIdentifiers ?? [source?.identifier ?? ""]).map(eventRowKey);
  const [choices, changeChoices] = useSharedReportChoices({ alert, trackedEvent }, source?.identifier ?? "", isCrash && trackedEvent !== undefined, rowKeys, eventRowKey(source?.identifier ?? ""), reportEditing, onNotify);
  // By report and not by place: another incident at the same corner has to be published too.
  const [ownPostedAt, markPostedHere] = usePostedMark(`incident@${trackedEvent?.identifier ?? source?.identifier ?? ""}`);
  const postedAt: number | null = trackedEvent?.postedAt ?? ownPostedAt;
  const transportLineNames: string[] | null = useTransportLineNames(isCrash ? source?.coordinates : undefined);
  if (!source) return null;
  const isPriority: boolean = Boolean(alert?.priorityKind ?? trackedEvent);
  const viewers: EventViewer[] = trackedEvent?.viewers ?? [];
  const ringState: PinRingState = trackedEvent?.review?.status ?? (viewers.length > 0 ? "viewed" : null);
  // Marked by an operator. What Waze drops by itself cannot be taken back.
  const isRetired: boolean = Boolean(trackedEvent && !trackedEvent.isActive && trackedEvent.solvedBy);
  // Combined reports (src/waze/eventGroups.ts): how many Waze reports this one stands for.
  const reportCount: number = trackedEvent?.memberIdentifiers?.length ?? alert?.reportCount ?? 1;
  const kind: PriorityEventKind | null | undefined = trackedEvent?.kind ?? alert?.priorityKind;
  const eyebrow: string = (kind ? incidentKindLabel(kind) : source.label || "Reporte Waze") + (reportCount > 1 ? ` · ${reportCount} reportes` : "");
  const title: string = location.streetName || source.street || source.description || source.city || source.label;
  const canRelocate: boolean = Boolean(isPriority && trackedEvent && (trackedEvent.isActive || isRetired));
  const isRelocating: boolean = canRelocate && relocation?.identifier === trackedEvent?.identifier;
  // Whether a crash has to be published on X: only on a bus route. Nothing is said while that is unknown.
  const isPostRequired: boolean | null = isCrash && transportLineNames !== null ? transportLineNames.length > 0 : null;
  const postTile: NoticeTile | null = postedAt
    ? { iconName: "x-logo", color: NOTICE_COLORS.good, value: "Publicado", title: `Publicado en X${trackedEvent?.postedAt && trackedEvent.postedBy ? ` por ${trackedEvent.postedBy}` : ""} a las ${formatClockTime(postedAt)}` }
    : isPostRequired === null
      ? null
      : { iconName: "x-logo", color: isPostRequired ? NOTICE_COLORS.good : NOTICE_COLORS.optional, value: isPostRequired ? "Requerido" : "No requerido", title: isPostRequired ? "Publicar en X es requerido" : "Publicar en X no es requerido" };
  return (
    <div className="popup">
      <PopupHeader iconName={source.iconName} color={source.color} title={title} subtitle={cornersSubtitle(streetLookup)} eyebrow={eyebrow} ringState={ringState} aside={alert && <DriversScore alert={alert} wazeFetchedAt={wazeFetchedAt} />} />
      <NoticeRow
        tiles={[
          isPriority && trackedEvent ? stateTile(trackedEvent) : null,
          postTile,
          isPriority && trackedEvent?.isActive ? kindTile(trackedEvent, isOnline, onChangeKind) : null,
          canRelocate && trackedEvent ? pointTile(trackedEvent, onStartRelocation, onResetRelocation) : null,
        ]}
      />
      {isRelocating && <NoticeLine iconName="map-pin" color={NOTICE_COLORS.ended}>Arrastrá el punto del mapa al lugar exacto y guardá.</NoticeLine>}
      {nearbyWork && <NearbyWorkNote nearbyWork={nearbyWork} onOpenWork={onOpenWork} />}
      {isPriority && !isOnline && <OfflineNotice />}
      <DetailTable
        rows={[
          ["Ciudad", cityIfNotMontevideo(source.city)],
          ["Descripción", source.description === title ? "" : source.description],
          ["Inicio", source.publishedAt ? `${formatClockTime(source.publishedAt)} · ${formatTimeAgo(source.publishedAt)}` : ""],
          ...reportChoiceRows(choices, changeChoices, isPriority),
        ]}
      />
      <SourcesBlock sources={trafficLightSources} current="waze" onOpen={onOpenSource} />
      {/* "No requerido" already says that no line passes by the point. */}
      <div className={`popup-buses ${isPostRequired === false ? "is-without-lines" : ""}`}>{busList}</div>
      <PopupFooter>
        {isRelocating && (
          <>
            <button type="button" className="button primary" onClick={onSaveRelocation}>Guardar ubicación</button>
            <button type="button" className="button" onClick={onCancelRelocation}>Cancelar</button>
          </>
        )}
        {isPriority && <ReviewButtons trackedEvent={trackedEvent} isOnline={isOnline} onReview={onReview} />}
        <CopyInfoButton
          onNotify={onNotify}
          text={async () => {
            const settled: StreetLocation = await settledLocation(source.coordinates, source.street, location);
            const street: string = settled.streetName || source.street;
            const incidentKind: PriorityEventKind | null | undefined = alert?.priorityKind ?? trackedEvent?.kind;
            return buildIncidentText({
              // The sentence adds the streets itself, so the report goes in by its label alone. describeEvent brings the
              // description or the city, for a point where no street is known.
              incident: incidentKind === "accident" ? "Siniestro" : incidentKind === "stopped" ? "Vehículo detenido" : street ? source.label : describeEvent(source),
              street,
              cornerStreet: settled.crossStreetBefore,
              farStreet: settled.crossStreetAfter,
              // A broken traffic light obstructs no direction.
              direction: alert && wazeAlertKind(alert) === "trafficLight" ? "" : choices.direction,
              // Waze's other reports (a pothole, a broken light) do not say that they block a lane.
              lanes: isPriority ? laneSentence(choices) : "",
            });
          }}
        />
        <CopyRowButton source={{ alert, trackedEvent }} choices={choices} operatorFirstName={operatorFirstName} onNotify={onNotify} />
        {trackedEvent && (trackedEvent.isActive || isRetired) && (
          <StateButton mark="retired" isMarked={isRetired} isDisabled={!isOnline} onToggle={() => onSolve(trackedEvent, !isRetired)} />
        )}
        {/* Like the sheet's reports: Waze drivers rarely report a fixed light again, so the pin would stay for
            hours. "Ya funciona" takes the corner's Waze faults off every operator's map. */}
        {alert && onRemoveWazeFaults && trafficLightSources && (
          <button
            type="button"
            className="button is-solve"
            title="Lo saca del mapa para todos"
            onClick={() => onRemoveWazeFaults([alert.identifier, ...trafficLightSources.wazeFaults.map((fault: WazeAlertFeature) => fault.identifier)])}
          >
            <Icon name="check" size={14} /> Ya funciona
          </button>
        )}
        {(alert?.priorityKind ?? trackedEvent?.kind) && (
          <PostButtons
            posted={{ at: postedAt, onPosted: () => { markPostedHere(); if (trackedEvent) onPosted(trackedEvent); } }}
            presets={(alert?.priorityKind ?? trackedEvent?.kind) === "accident" ? CRASH_PRESETS : SLOW_TRAFFIC_PRESETS}
            values={{ place: [location.streetName || source.street, location.crossStreetBefore && location.crossStreetAfter ? `entre ${location.crossStreetBefore} y ${location.crossStreetAfter}` : location.crossStreetBefore ? `y ${location.crossStreetBefore}` : ""].filter(Boolean).join(" "), obstruction: choices.obstruction, direction: choices.direction, hasPoliceNearby }}
            onNotify={onNotify}
          />
        )}
      </PopupFooter>
    </div>
  );
}

// A street work or closure from "Actividad en vía pública" (src/viaPublica/viaPublica.ts): where, how
// much of the street, when, why, who to call, and the permit's full text. Phone numbers are tel: links.
export function WorkPopup({ work, onNotify, hasPoliceNearby = false }: { work: ViaPublicaWork | undefined; onNotify: (message: string, isSuccess: boolean) => void; hasPoliceNearby?: boolean }): ReactElement | null {
  if (!work) return null;
  return (
    <div className="popup">
      <PopupHeader iconName="construction" color={work.color} title={work.streets} eyebrow={`Vía pública · ${work.kindLabel}`} />
      <NoticeRow tiles={[work.stateLabel ? { iconName: "construction", color: work.color, value: work.stateLabel } : null]} />
      <DetailTable
        rows={[
          ["Fechas", work.dateText],
          ["Motivo", work.reasonLabel],
          ["Empresa", work.companyName],
          ["Referente", work.contactName],
          [
            "Teléfono",
            work.phoneNumbers.length > 0 && (
              <span className="work-phones">
                {work.phoneNumbers.map((phone: string) => (
                  <a key={phone} className="text-link" href={`tel:${phone.replace(/[^\d+]/g, "")}`}>
                    {phone}
                  </a>
                ))}
              </span>
            ),
          ],
          ["Solicitud", work.requestNumber],
        ]}
      />
      {work.description && (
        <PopupSection title="Detalle del permiso">
          <div className="popup-html work-description">{work.description}</div>
        </PopupSection>
      )}
      <PopupFooter>
        <CopyInfoButton onNotify={onNotify} text={`${work.kindLabel || "Obras"} por ${work.streets}.`} />
        <CopyTextButton text={work.streets} onCopied={onNotify} />
        <PostButtons presets={CLOSED_STREET_PRESETS} values={{ place: work.streets, obstruction: "", direction: "", hasPoliceNearby }} onNotify={onNotify} />
      </PopupFooter>
    </div>
  );
}

// A congestion or irregularity line.
// Congestions also get "Copiar fila", copied as a "Demora".
interface LinePopupProps {
  line: WazeLineFeature | undefined;
  operatorFirstName: string;
  onNotify: (message: string, isOk: boolean) => void;
  hasPoliceNearby?: boolean;
}

export function LinePopup({ line, operatorFirstName, onNotify, hasPoliceNearby = false }: LinePopupProps): ReactElement | null {
  const middlePoint: LatitudeLongitude | undefined = line ? line.coordinates[Math.floor(line.coordinates.length / 2)] : undefined;
  const streetLookup: StreetLocationState = useStreetLocation(middlePoint, line?.street ?? "");
  const location: StreetLocation = streetLookup.location;
  const [choices, changeChoices] = useReportChoices({ line }, line?.identifier ?? "");
  if (!line) return null;
  return (
    <div className="popup">
      <PopupHeader iconName={line.layer === "jams" ? "turtle" : "route"} color={line.color} title={location.streetName || line.street || line.name} subtitle={cornersSubtitle(streetLookup)} eyebrow={line.layer === "jams" ? "Congestión" : "Irregularidad"} />
      <DetailTable rows={[["Ciudad", cityIfNotMontevideo(line.city)], ...line.details, ...(line.layer === "jams" ? reportChoiceRows(choices, changeChoices) : [])]} />
      {line.layer === "jams" && (
        <PopupFooter>
          <CopyRowButton source={{ line }} choices={choices} operatorFirstName={operatorFirstName} onNotify={onNotify} />
          <PostButtons
            presets={SLOW_TRAFFIC_PRESETS}
            values={{ place: [location.streetName || line.street, location.crossStreetBefore && location.crossStreetAfter ? `entre ${location.crossStreetBefore} y ${location.crossStreetAfter}` : location.crossStreetBefore ? `y ${location.crossStreetBefore}` : ""].filter(Boolean).join(" "), obstruction: choices.obstruction, direction: choices.direction, hasPoliceNearby }}
            onNotify={onNotify}
          />
        </PopupFooter>
      )}
    </div>
  );
}

// A CCTV camera from My Maps, with a button to copy what the video system needs: its web address for the
// cameras watched in a browser (Antel TV), besides its name.
export function CameraPopup({ camera, onCopied }: { camera: CameraFeature | undefined; onCopied: (message: string, isOk: boolean) => void }): ReactElement | null {
  if (!camera) return null;
  const link: string = findCameraLink(camera);
  return (
    <div className="popup">
      <PopupHeader iconName="cctv" color={CAMERA_COLOR} title={camera.name} eyebrow={camera.layerName} />
      <DetailTable rows={camera.extraFields} />
      {/* The description is sanitised in parseKml.ts before it gets here. */}
      {camera.descriptionHtml && <div className="popup-html" dangerouslySetInnerHTML={{ __html: camera.descriptionHtml }} />}
      <PopupFooter>
        <CopyTextButton text={camera.name} onCopied={onCopied} />
        {link && <CopyTextButton text={link} label="Copiar URL" onCopied={onCopied} />}
      </PopupFooter>
    </div>
  );
}

// "06/12 14:05" in Montevideo time, for the sensor's last report.
function formatDateAndTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("es-UY", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Montevideo" });
}

// A titled block of a detail drawer (`title` is a small uppercase heading), so a long popup reads as a few groups
// instead of one stack of rows. Used by TransportPopup and WorkPopup.
function PopupSection({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="popup-section">
      <h4 className="popup-section-title">{title}</h4>
      {children}
    </section>
  );
}

// The bus routes under a click on the "Líneas de transporte" layer (src/transport/transportLines.ts): every
// line that passes there, with its sub-line code, route and direction, and the street the click is on.
export function TransportPopup({ hit }: { hit: TransportHit | null }): ReactElement | null {
  const streetLookup: StreetLocationState = useStreetLocation(hit?.coordinates, "");
  if (!hit) return null;
  const lineNames: string[] = [...new Set(hit.routes.map((route: TransportRoute) => route.lineName))];
  return (
    <div className="popup">
      <PopupHeader iconName="route" color="#d9707a" title={hit.isLoading ? "Buscando líneas…" : lineNames.length ? `Línea${lineNames.length === 1 ? "" : "s"} ${lineNames.join(", ")}` : "Sin líneas aquí"} eyebrow="Líneas de transporte" subtitle={streetLookup.isLoading || streetLookup.location.streetName ? [streetLookup.location.streetName, cornersSubtitle(streetLookup)].filter(Boolean).join(" ") : ""} />
      <PopupSection title={hit.routes.length ? `Recorridos (${hit.routes.length})` : "Recorridos"}>
        {hit.errorMessage && <p className="small muted">No se pudo leer la capa: {hit.errorMessage}. Solo funciona desde la red de la IM.</p>}
        {!hit.isLoading && !hit.errorMessage && !hit.routes.length && <p className="small muted">No hay recorridos justo en el punto clicado. Probá más cerca de la línea.</p>}
        {hit.isLoading && <p className="small muted">Buscando…</p>}
        {lineNames.map((lineName: string) => (
          <div key={lineName} className="popup-subsection">
            <div className="popup-subsection-title">Línea {lineName}</div>
            {hit.routes
              .filter((route: TransportRoute) => route.lineName === lineName)
              .map((route: TransportRoute) => (
                <DetailTable key={`${route.subLineCode}|${route.directionDescription}`} rows={[["Sublínea", route.subLineCode], ["Recorrido", route.routeDescription], ["Sentido", route.directionDescription]]} />
              ))}
          </div>
        ))}
      </PopupSection>
      {hit.routes.length > 0 && (
        <PopupSection title="Aviso">
          <p className="small muted" style={{ margin: 0 }}>Principal línea de transporte: si hay incidentes sobre esta calle, publicarlos en X.</p>
        </PopupSection>
      )}
    </div>
  );
}

interface SensorPopupProps {
  sensor: AcyclicaSensor | undefined;
  // App's clock, so "hace X min" stays current while the popup is open.
  now: number;
  onCopied: (message: string, isOk: boolean) => void;
}

// An Acyclica sensor clicked on the map (src/sensors/useSensorStatus.ts gives the data, MapView draws the pin): its state,
// when it last reported and its device number. Its name already is the corner it is on.
export function SensorPopup({ sensor, now, onCopied }: SensorPopupProps): ReactElement | null {
  if (!sensor) return null;
  const state: "working" | "down" | "ignored" = sensor.isIgnored ? "ignored" : sensor.isDown ? "down" : "working";
  const iconName: string = state === "down" ? "wifi-off" : "radio";
  const stateNotice: Pick<NoticeTile, "value" | "detail" | "color"> =
    state === "working" ? { value: "Funcionando", color: NOTICE_COLORS.good } : state === "down" ? { value: "Caído", detail: "sin datos hace más de 15 min", color: NOTICE_COLORS.bad } : { value: "Fuera de servicio", detail: "ignorado", color: NOTICE_COLORS.neutral };
  const lastReportText: string = sensor.lastReport ? `${formatDateAndTime(sensor.lastReport)} · ${formatTimeAgo(sensor.lastReport, now)}` : "Nunca";
  return (
    <div className="popup">
      <PopupHeader iconName={iconName} color={SENSOR_COLORS[state]} title={sensor.name} eyebrow="Sensor Acyclica" badgeClass="is-sensor" />
      <NoticeRow tiles={[{ iconName, ...stateNotice }]} />
      <DetailTable rows={[["Último dato", lastReportText], ["Dispositivo", `N.º ${sensor.identifier}`]]} />
      <PopupFooter>
        <CopyTextButton text={sensor.name} onCopied={onCopied} />
      </PopupFooter>
    </div>
  );
}

// "Encendido" and "Apagado" of a controller, shared by everyone, in the colours of the incidents' marks and like them: the
// one that is set turns into "Deshacer". App sends the clicks through useSharedState.sendControllerMark.
function ControllerMarkButton({ state, mark, isOnline, onMark }: { state: "on" | "off"; mark: ControllerMark | undefined; isOnline: boolean; onMark: (state: ControllerMarkState | null) => void }): ReactElement {
  const isMarked: boolean = mark?.state === state;
  const label: string = state === "on" ? "Encendido" : "Apagado";
  return (
    <button
      type="button"
      className={`button state-button ${state === "on" ? "is-confirmed" : "is-not_found"}`}
      disabled={!isOnline}
      title={isMarked ? `Quitar la marca “${label}” para todos` : `Marcar como ${label.toLowerCase()} para todos`}
      onClick={(clickEvent) => clickEvent.detail <= 1 && onMark(isMarked ? null : state)}
    >
      <Icon name={isMarked ? "undo" : state === "on" ? "check" : "x"} size={14} /> {isMarked ? "Deshacer" : label}
    </button>
  );
}

// Who opened or marked the controller, and when. With the date: a mark lasts as long as the failure, which can be days.
function controllerMarkTile(mark: ControllerMark): NoticeTile {
  return {
    iconName: mark.state === "viewed" ? "eye" : "traffic-light",
    color: mark.state === "on" ? NOTICE_COLORS.good : mark.state === "off" ? NOTICE_COLORS.bad : NOTICE_COLORS.opened,
    value: CONTROLLER_MARK_LABELS[mark.state],
    title: `${CONTROLLER_MARK_LABELS[mark.state]} por ${mark.userName} ${formatDateAndTime(mark.markedAt)}`,
  };
}

interface ControllerPopupProps {
  // The buses on their way to it (src/components/ApproachingBusList.tsx).
  busList?: ReactNode;
  // The operators' mark on this controller, shared by everyone (useSharedState).
  mark: ControllerMark | undefined;
  // Today's marks of its earlier failures.
  pastMarks: PastControllerMark[] | undefined;
  isOnline: boolean;
  onMark: (controllerIdentifier: string, state: ControllerMarkState | null) => void;
  // The sheet reports and Waze faults at the same corner (incidentSources.ts).
  trafficLightSources?: TrafficLightSources | null;
  onOpenSource?: (selection: MapSelection) => void;
  controller: OmniaController | undefined;
  now: number;
  onCopied: (message: string, isSuccess: boolean) => void;
  // Antel / UTE service numbers (serviceNumbers.ts); null while loading or when unavailable.
  serviceDirectory?: ServiceDirectory | "error" | null;
}

// An Omnia controller that is not "On" (useControllerStatus): its status, since when this browser sees it so,
// the plan and the roadside unit, as Omnia reports them.
export function ControllerPopup({ controller, mark, pastMarks = [], isOnline, onMark, now, onCopied, trafficLightSources = null, onOpenSource, serviceDirectory = null, busList }: ControllerPopupProps): ReactElement | null {
  if (!controller) return null;
  const color: string = controller.isAlarm ? controllerStatusColor(controller.status) : "#16a34a";
  const sinceText: string = controller.alarmSince ? `${formatDateAndTime(controller.alarmSince)} · ${formatTimeAgo(controller.alarmSince, now)}` : controller.isAlarm ? "Antes de activar el monitoreo" : "";
  const markAs = (state: ControllerMarkState | null): void => onMark(controller.identifier, state);
  return (
    <div className="popup">
      <PopupHeader iconName="traffic-light" color={color} title={controller.intersection} eyebrow={`Controlador ${controller.identifier}`} badgeClass="is-controller" />
      <NoticeRow tiles={[{ iconName: "traffic-light", color, value: mark ? `Omnia: ${controller.status}` : controller.status }, mark ? controllerMarkTile(mark) : null]} />
      {!isOnline && <OfflineNotice />}
      <ControllerWebNotice controller={controller} />
      <DetailTable
        rows={[
          ["Desde", sinceText],
          ["Plan", controller.plan],
          ...serviceNumberRows(controller, serviceDirectory, onCopied),
        ]}
      />
      {/* The marks of today's earlier failures, which are not the state of the controller. */}
      {pastMarks.length > 0 && (
        <PopupSection title="Marcas anteriores de hoy">
          {pastMarks.map((pastMark: PastControllerMark) => (
            <div key={pastMark.markedAt}>
              {formatClockTime(pastMark.markedAt)} · {CONTROLLER_MARK_LABELS[pastMark.state]} por <span title={pastMark.userName}>{firstNameOf(pastMark.userName)}</span>
            </div>
          ))}
        </PopupSection>
      )}
      <SourcesBlock sources={trafficLightSources} current="controller" onOpen={onOpenSource} />
      {serviceDirectory && serviceDirectory !== "error" && <ContactSection contacts={serviceDirectory.contacts} />}
      <div className="popup-buses">{busList}</div>
      <PopupFooter>
        <ControllerMarkButton state="on" mark={mark} isOnline={isOnline} onMark={markAs} />
        <ControllerMarkButton state="off" mark={mark} isOnline={isOnline} onMark={markAs} />
        {/* Only the corner ("Mercedes y Fernández Crespo"), without "Controlador 23.37". */}
        <CopyTextButton text={controller.intersection} onCopied={onCopied} />
        <ControllerWebButton controller={controller} />
      </PopupFooter>
    </div>
  );
}

// The "Antel" and "UTE" rows of a controller: its service numbers (click to copy), matched by the code in Omnia's title
// (serviceNumbers.ts). Each company always shows: its numbers, or why there are none.
function serviceNumberRows(controller: OmniaController, directory: ServiceDirectory | "error" | null, onCopied: (message: string, isSuccess: boolean) => void): Array<[string, ReactNode]> {
  const loadedDirectory: ServiceDirectory | null = directory && directory !== "error" ? directory : null;
  const numbers = loadedDirectory?.byControllerCode.get(controller.codeNumber);
  const copyValue = async (value: string): Promise<void> => {
    const isCopied: boolean = await copyPlainText(value);
    onCopied(isCopied ? `Copiado: ${value}` : "No se pudo copiar", isCopied);
  };
  const companyValue = (serviceNumbers: string[], notes: string[] = []): ReactNode =>
    serviceNumbers.length ? (
      <>
        <span className="service-values">
          {serviceNumbers.map((serviceNumber: string) => (
            <button key={serviceNumber} type="button" className="service-value" title="Copiar el número de servicio" onClick={() => void copyValue(serviceNumber)}>
              {serviceNumber}
            </button>
          ))}
        </span>
        {notes.map((note: string) => <div key={note} className="small muted">{note}</div>)}
      </>
    ) : (
      <span className="muted">{directory === "error" ? "No se pudo cargar la lista de números" : !loadedDirectory ? "Cargando números…" : notes[0] ?? "Sin número para este controlador"}</span>
    );
  return [["Antel", companyValue(numbers?.antel ?? [], numbers?.antelNotes ?? [])], ["UTE", companyValue(numbers?.ute ?? [])]];
}

// "Información de contacto": the two phone numbers and the e-mail an operator gives when Antel or UTE ask for a
// contact. They are the same for every controller, so they are folded and a click opens them.
function ContactSection({ contacts }: { contacts: ServiceContacts }): ReactElement {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const sectionReference = useRevealOnOpen<HTMLDivElement>(isOpen);
  return (
    <div ref={sectionReference} className={`popup-section contact-section ${isOpen ? "" : "is-collapsed"}`}>
      <button type="button" className="section-toggle" onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}>
        <Icon name="chevron-down" size={16} className="section-chevron" />
        <span className="popup-section-title grow">Información de contacto</span>
      </button>
      {isOpen && (
        <DetailTable
          rows={[
            ["Dar número de Gustavo Fleitas", contacts.gustavoFleitasPhone],
            ["Otro número: cel operadores 1", contacts.operatorsPhone],
            ["Correo de operadores", contacts.operatorsEmail],
          ]}
        />
      )}
    </div>
  );
}

// "Abrir web": opens the controller's own page in a new window (src/controllers/controllerWeb.ts). With the CGM
// Conector up to date, the map first asks which of the two addresses answers and opens that one; if none does,
// the popup says the controller's web service is down (ControllerWebNotice). Without it (or with an older
// one), the usual address opens directly and a link offers the other one.
function ControllerWebButton({ controller }: { controller: OmniaController }): ReactElement {
  // "Abrir web" running its own search; otherwise the popup shows what the background check found
  // (src/controllers/controllerWebStatus.ts checks every controller out of "On" ahead of time, gently).
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const webState: ControllerWebState | undefined = useControllerWebState(controller.identifier);
  const [primaryAddress, cgiAddress] = controllerWebAddresses(controller.identifier);
  const canCheck: boolean = connectorState() === "current";
  const state: "idle" | "checking" | "available" | "down" =
    !canCheck || !controller.isAlarm && !webState ? "idle" : isSearching || !webState ? "checking" : webState.state;
  const workingAddress: string | null = webState?.address ?? null;

  const open = async (): Promise<void> => {
    if (!canCheck) {
      window.open(primaryAddress, "_blank", "noopener");
      return;
    }
    // Already known to answer: straight there.
    if (state === "available" && workingAddress) {
      window.open(workingAddress, "_blank", "noopener");
      return;
    }
    // Otherwise the window opens right away (still inside the click, so the browser allows it) with a "Buscando…"
    // page in the map's look (controllerWebWindow.ts) that shows each address being tried, then goes to the one
    // that answers. A controller already found down is tried again, in case its web came back.
    const webWindow: ControllerWebWindow | null = openControllerWebWindow(controller.shortNumber, controller.intersection, [primaryAddress, cgiAddress]);
    setIsSearching(true);
    const address: string | null = await findWorkingControllerWeb(controller.identifier, (index, addressState) => webWindow?.setAddressState(index, addressState));
    recordControllerWebResult(controller.identifier, address);
    setIsSearching(false);
    if (address) {
      if (webWindow) webWindow.goTo(address);
      else window.open(address, "_blank", "noopener");
    } else {
      webWindow?.showDown();
    }
  };
  return (
    <button
      type="button"
      className="button"
      onClick={() => void open()}
      title={state === "checking" ? "Comprobando la web del controlador…" : state === "available" ? "La web del controlador está disponible" : "Abre la página del controlador en una ventana nueva"}
    >
      <Icon name={state === "checking" ? "refresh-cw" : "external-link"} size={14} className={state === "checking" ? "is-spinning" : ""} /> Abrir web
    </button>
  );
}

// What an operator has to know about the controller's page: that it is down, or how to try the other address when the map
// cannot check by itself. When it works there is nothing to say.
function ControllerWebNotice({ controller }: { controller: OmniaController }): ReactElement | null {
  const webState: ControllerWebState | undefined = useControllerWebState(controller.identifier);
  const [primaryAddress, cgiAddress] = controllerWebAddresses(controller.identifier);
  if (connectorState() !== "current") {
    return (
      <p className="small muted popup-note">
        ¿No carga la web?{" "}
        <a className="text-link" href={cgiAddress} target="_blank" rel="noopener noreferrer" title={`Con CGM Conector ${MINIMUM_CONNECTOR_VERSION} o más nuevo el mapa prueba solo cuál abre y avisa si el servicio está caído.`}>
          Probar la otra página
        </a>
      </p>
    );
  }
  if (webState?.state !== "down") return null;
  return (
    <NoticeLine iconName="wifi-off" color={NOTICE_COLORS.bad}>
      <strong>La web del controlador no responde.</strong> Sin respuesta en {primaryAddress.replace("http://", "")} ni en la página cgi.
    </NoticeLine>
  );
}

// The bus lines whose route passes under a point (the "Líneas de transporte" layer's GeoServer), so a crash popup can
// say whether posting on X is required. Null while unknown: no point, still loading, or outside the IM network.
function useTransportLineNames(coordinates: LatitudeLongitude | undefined): string[] | null {
  const [lineNames, setLineNames] = useState<string[] | null>(null);
  const latitude: number | undefined = coordinates?.[0];
  const longitude: number | undefined = coordinates?.[1];
  useEffect(() => {
    setLineNames(null);
    if (latitude === undefined || longitude === undefined) return;
    let isCancelled: boolean = false;
    fetchTransportRoutes(transportInfoUrlForPoint([latitude, longitude]))
      .then((routes: TransportRoute[]) => {
        if (!isCancelled) setLineNames([...new Set(routes.map((route: TransportRoute) => route.lineName).filter(Boolean))]);
      })
      .catch(() => undefined);
    return () => {
      isCancelled = true;
    };
  }, [latitude, longitude]);
  return lineNames;
}

// "Publicar", with the logo of X: a single button. With one preset it publishes at once; with several it opens a short list of
// them to pick from. Publishing opens the post with its text and copies its picture, to paste into it.
// Choosing a post means it was published: the button then reads "Publicado en X" and still lets the operator post again.
// Of an accident or stopped vehicle everyone sees it (`postedAt` of the event); the rest is kept in this browser, per
// place and kind of post, for a day.
const POSTED_STORAGE_KEY: string = "cgm.postedOnX";
const POSTED_KEEP_MILLISECONDS: number = 24 * 60 * 60 * 1000;
function readPostedKeys(): Record<string, number> {
  try {
    const stored: Record<string, number> = JSON.parse(localStorage.getItem(POSTED_STORAGE_KEY) ?? "{}");
    const now: number = Date.now();
    return Object.fromEntries(Object.entries(stored).filter(([, postedAt]: [string, number]) => now - postedAt < POSTED_KEEP_MILLISECONDS));
  } catch {
    return {};
  }
}

// When something was published from this browser, and the function that marks it as published now.
function usePostedMark(postKey: string): [number | null, () => void] {
  const [postedAt, setPostedAt] = useState<number | null>(() => readPostedKeys()[postKey] ?? null);
  useEffect(() => {
    setPostedAt(readPostedKeys()[postKey] ?? null);
  }, [postKey]);
  const markPosted = (): void => {
    const now: number = Date.now();
    setPostedAt(now);
    try {
      localStorage.setItem(POSTED_STORAGE_KEY, JSON.stringify({ ...readPostedKeys(), [postKey]: now }));
    } catch {
      // Storage can be full or blocked: the button still shows "Publicado en X" for this popup.
    }
  };
  return [postedAt, markPosted];
}

// `posted` comes from an incident, whose mark is shared; without it the button keeps its own in this browser.
function PostButtons({ presets, values, onNotify, posted }: { presets: XPreset[]; values: PostValues; posted?: { at: number | null; onPosted: () => void }; onNotify: (message: string, isSuccess: boolean) => void }): ReactElement {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [ownPostedAt, markPostedHere] = usePostedMark(`${presets.map((preset: XPreset) => preset.label).join("|")}@${values.place}`);
  const postedAt: number | null = posted ? posted.at : ownPostedAt;
  const menuReference = useRevealOnOpen<HTMLDivElement>(isOpen);
  const publish = (preset: XPreset, imageFile: string = preset.imageFile): void => {
    setIsOpen(false);
    void publishOnX(preset, values, imageFile).then((hasImage: boolean) =>
      onNotify(hasImage ? "Imagen copiada: pegala en el post de X (Cmd/Ctrl+V)" : "No se pudo copiar la imagen: adjuntala a mano", hasImage),
    );
    if (posted) posted.onPosted();
    else markPostedHere();
  };
  const hasChoices: boolean = presets.length > 1;
  return (
    <div className="post-menu">
      <button aria-label={postedAt ? undefined : "Publicar en X"} className={`button ${postedAt ? "is-posted" : ""}`} aria-expanded={hasChoices ? isOpen : undefined} onClick={() => (hasChoices ? setIsOpen(!isOpen) : publish(presets[0]))} title={postedAt ? `Publicado a las ${formatClockTime(postedAt)}. Tocá para publicar de nuevo` : hasChoices ? "Elegir el tipo de post" : presets[0].label}>
        <Icon name={postedAt ? "check" : "x-logo"} size={postedAt ? 14 : 12} /> {postedAt ? "Publicado en X" : "Publicar"}{hasChoices && <Icon name="chevron-down" size={14} />}
      </button>
      {hasChoices && isOpen && (
        <PostMenuList presets={presets} previewValues={values} listReference={menuReference} onPublish={publish} />
      )}
    </div>
  );
}

// "Copiar información": the incident as one formal sentence (src/events/incidentText.ts). `text` is either the
// sentence or a function that waits for the street lookup, so a click before the corners arrive still copies
// them (the same answer "Copiar fila" gets).
function CopyInfoButton({ text, onNotify }: { text: string | (() => Promise<string>); onNotify: (message: string, isSuccess: boolean) => void }): ReactElement {
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const copy = async (): Promise<void> => {
    setIsBusy(true);
    try {
      const finalText: string = typeof text === "string" ? text : await text();
      const isCopied: boolean = await copyPlainText(finalText);
      onNotify(isCopied ? `Copiado: ${finalText}` : "No se pudo copiar", isCopied);
    } finally {
      setIsBusy(false);
    }
  };
  return (
    <button className="button" onClick={() => void copy()} disabled={isBusy}>
      <Icon name={isBusy ? "refresh-cw" : "copy"} size={14} className={isBusy ? "is-spinning" : ""} /> Copiar información
    </button>
  );
}

// The location for a copy button: the shared lookup's answer, or `fallback` when it fails.
function settledLocation(coordinates: LatitudeLongitude | undefined, wazeStreetName: string, fallback: StreetLocation): Promise<StreetLocation> {
  return coordinates ? lookUpLocation(coordinates, wazeStreetName).catch(() => fallback) : Promise.resolve(fallback);
}

// The three states of a traffic-light report, in Spanish.
export const TRAFFIC_LIGHT_STATUS_LABELS: Record<TrafficLightStatusKind, string> = { new: "Nuevo", in_progress: "En gestión", resolved: "Solucionado" };

// "06/12 10:20" in Montevideo time, for the report list.
function formatShortDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("es-UY", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Montevideo" });
}

// A corner with traffic-light reports from the intake sheet (src/trafficLights/useTrafficLightReports.ts).
// The title is the official corner the typed text was matched to; when the match is doubtful a warning shows
// what the sheet says, so the operator can judge. Every report links to its "Ubicación" cell in the sheet,
// to correct the place by hand (the map picks the change up on its next poll).
// The buttons at the bottom record a decision for everyone without writing to the sheet (App's markTrafficLights).
interface TrafficLightPopupProps {
  // The buses on their way to it (src/components/ApproachingBusList.tsx).
  busList?: ReactNode;
  group: TrafficLightGroup | undefined;
  onMark: (keys: string[], state: TrafficLightMarkState) => void;
  onNotify: (message: string, isSuccess: boolean) => void;
  hasPoliceNearby?: boolean;
  // The Omnia controller and Waze faults at the same corner (incidentSources.ts).
  trafficLightSources?: TrafficLightSources | null;
  onOpenSource?: (selection: MapSelection) => void;
}

export function TrafficLightPopup({ group, onMark, onNotify, hasPoliceNearby = false, trafficLightSources = null, onOpenSource, busList }: TrafficLightPopupProps): ReactElement | null {
  if (!group) return null;
  const openKeys: string[] = group.reports.filter((report: TrafficLightReport) => report.statusKind !== "resolved").map((report) => report.key);
  const solvedHereKeys: string[] = group.reports.filter((report: TrafficLightReport) => report.solvedNote).map((report) => report.key);
  // "Visto": someone is on it. It stays open, and new reports at this corner are not announced again.
  const seenReport: TrafficLightReport | undefined = group.reports.find((report: TrafficLightReport) => report.seen && report.statusKind !== "resolved");
  const newest: TrafficLightReport = group.reports[0];
  const typedTexts: string[] = [...new Set(group.reports.map((report: TrafficLightReport) => report.locationText))];
  return (
    <div className="popup">
      <PopupHeader iconName="traffic-light" color={TRAFFIC_LIGHT_COLORS[group.statusKind]} title={group.place.label || newest.locationText} eyebrow="Semáforo · Planilla" />
      <NoticeRow
        tiles={[
          { iconName: "traffic-light", color: TRAFFIC_LIGHT_COLORS[group.statusKind], value: TRAFFIC_LIGHT_STATUS_LABELS[group.statusKind] },
          seenReport?.seen ? { iconName: "eye", color: NOTICE_COLORS.good, value: "Visto", title: `Visto por ${seenReport.seen.by || "alguien"} ${formatClockTime(seenReport.seen.at)}` } : null,
        ]}
      />
      {group.place.confidence === "doubtful" && (
        <NoticeLine iconName="triangle-alert" color={NOTICE_COLORS.warning}>
          Ubicación dudosa: la planilla dice <strong>"{typedTexts.join('", "')}"</strong>. Verificá el punto o corregí la celda.
        </NoticeLine>
      )}
      <DetailTable
        rows={[
          ["Motivo", newest.reason || "Sin motivo"],
          ["Gestión", newest.solvedNote || (newest.status === TRAFFIC_LIGHT_STATUS_LABELS[group.statusKind] ? "" : newest.status)],
          ["Notificado por", newest.notifiedBy],
          ["Último reporte", `${formatShortDateTime(newest.reportedAt)} · ${formatTimeAgo(newest.reportedAt)}`],
        ]}
      />
      <SourcesBlock sources={trafficLightSources} current="sheet" onOpen={onOpenSource} />
      <div className="popup-buses">{busList}</div>
      <PopupSection title={`Reportes de 7 días · ${group.reports.length}`}>
      <ul className="traffic-light-reports">
        {group.reports.slice(0, 8).map((report: TrafficLightReport) => (
          <li key={report.key} style={{ ["--report-color" as string]: TRAFFIC_LIGHT_COLORS[report.statusKind] }}>
            <span className="report-line">
              <span className="grow">
                <strong>{formatShortDateTime(report.reportedAt)}</strong> · {report.reason || "Sin motivo"}
                {report.entryType ? ` · ${report.entryType}` : ""}
              </span>
              <a className="text-link" href={report.cellUrl} target="_blank" rel="noreferrer" title={`Abrir la fila ${report.row} de la planilla`}>
                Editar
              </a>
            </span>
            <span className="small muted">
              "{report.locationText}"{report.status ? ` · ${report.status}` : ""}
              {report.solvedNote ? ` · ${report.solvedNote} (planilla sin actualizar)` : ""}
            </span>
          </li>
        ))}
      </ul>
      </PopupSection>
      <PopupFooter>
        {openKeys.length > 0 && !seenReport && (
          <button type="button" className="button state-button is-confirmed" onClick={() => onMark(openKeys, "seen")} title="Alguien lo está atendiendo: los nuevos reportes de esta esquina no vuelven a avisar">
            <Icon name="eye" size={14} /> Visto
          </button>
        )}
        {openKeys.length > 0 ? (
          <button type="button" className="button state-button is-retired" onClick={() => onMark(openKeys, "solved")}>
            <Icon name="check" size={14} /> Marcar como solucionado
          </button>
        ) : (
          solvedHereKeys.length > 0 && (
            <button type="button" className="button state-button is-retired" onClick={() => onMark(solvedHereKeys, "open")}>
              <Icon name="undo" size={14} /> Reabrir
            </button>
          )
        )}
        <CopyTextButton text={group.place.label || newest.locationText} onCopied={onNotify} />
        <button type="button" className="button" onClick={() => onMark(group.reports.map((report: TrafficLightReport) => report.key), "hidden")}>
          <Icon name="x" size={14} /> Quitar del mapa
        </button>
        <PostButtons presets={TRAFFIC_LIGHT_PRESETS} values={{ place: group.place.label || newest.locationText, obstruction: "", direction: "", hasPoliceNearby }} onNotify={onNotify} />
      </PopupFooter>
    </div>
  );
}

// One camera near a searched place, with its distance.
export interface NearbyCamera {
  camera: CameraFeature;
  distanceMeters: number;
}

interface PlacePopupProps {
  place: ResolvedPlace | null;
  nearbyCameras: NearbyCamera[];
  onPickCamera: (camera: CameraFeature) => void;
  onClear: () => void;
}

// The place picked in the top-bar search (src/components/GlobalSearch.tsx): its name, the closest
// cameras (clicking one opens it through App's pickCamera) and a button that removes the pin.
export function PlacePopup({ place, nearbyCameras, onPickCamera, onClear }: PlacePopupProps): ReactElement | null {
  if (!place) return null;
  return (
    <div className="popup">
      <PopupHeader iconName={place.streetLines.length ? "route" : "map-pin"} color="#121212" title={place.title} eyebrow={place.subtitle} />
      <PopupSection title="Cámaras cercanas">
      {nearbyCameras.length === 0 ? (
        <p className="small muted">No hay cámaras a menos de 1 km.</p>
      ) : (
        <ul className="nearby-cameras">
          {nearbyCameras.map(({ camera, distanceMeters }: NearbyCamera) => (
            <li key={camera.identifier}>
              <button className="nearby-camera" onClick={() => onPickCamera(camera)}>
                <span className="camera-suggestion-mark" aria-hidden="true" />
                <span className="grow">{camera.name}</span>
                <span className="small muted">{distanceMeters < 1000 ? `${Math.round(distanceMeters / 10) * 10} m` : `${(distanceMeters / 1000).toFixed(1)} km`}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      </PopupSection>
      <PopupFooter>
        <button type="button" className="button" onClick={onClear}>
          <Icon name="x" size={14} /> Quitar del mapa
        </button>
      </PopupFooter>
    </div>
  );
}

interface OwnPointPopupProps {
  point: OwnPoint | undefined;
  // Why nothing is followed now, or "".
  notice: string;
  busList: ReactNode;
  onRemove: (identifier: string) => void;
}

// A point the operator added with a right click (src/busCameras/ownPoints.ts): the buses going there and what they
// recorded, which App passes as `busList`, as for an accident.
export function OwnPointPopup({ point, notice, busList, onRemove }: OwnPointPopupProps): ReactElement | null {
  const streetLookup: StreetLocationState = useStreetLocation(point?.coordinates, point?.street ?? "");
  if (!point) return null;
  return (
    <div className="popup">
      <PopupHeader iconName={OWN_POINT_ICON} color={OWN_POINT_COLOR} title={streetLookup.location.streetName || point.street || "Punto en el mapa"} subtitle={cornersSubtitle(streetLookup)} eyebrow="Mi punto · solo en esta PC" />
      {notice && <NoticeLine iconName="info" color={NOTICE_COLORS.warning}>{notice}</NoticeLine>}
      <div className="popup-buses">{busList}</div>
      <PopupFooter>
        <button type="button" className="button" onClick={() => onRemove(point.identifier)} title="También borra sus grabaciones">
          <Icon name="x" size={16} /> Quitar punto
        </button>
      </PopupFooter>
    </div>
  );
}

interface SourcesBlockProps {
  sources: TrafficLightSources | null;
  // The popup it is shown in, left out of the list.
  current: "sheet" | "controller" | "waze";
  onOpen?: (selection: MapSelection) => void;
}

// "Fuentes en esta esquina": the other places the same traffic-light problem shows up within 60 m
// (incidentSources.ts): the intake sheet, the Omnia controller and Waze drivers. The sheet and the controller
// open their own popup.
function SourcesBlock({ sources, current, onOpen }: SourcesBlockProps): ReactElement | null {
  if (!sources) return null;
  const sheetGroup: TrafficLightGroup | null = current === "sheet" ? null : sources.sheetGroup;
  const controller: OmniaController | null = current === "controller" ? null : sources.controller;
  const wazeFaults: WazeAlertFeature[] = current === "waze" ? [] : sources.wazeFaults;
  if (!sheetGroup && !controller && !wazeFaults.length) return null;
  const earliestFault: number = Math.min(...wazeFaults.map((alert: WazeAlertFeature) => alert.publishedAt));
  return (
    <div className="popup-section sources-block">
      <h4 className="popup-section-title">Fuentes en esta esquina</h4>
      {sheetGroup && (
        <button type="button" className="source-line" onClick={() => onOpen?.({ kind: "trafficLight", identifier: sheetGroup.identifier })}>
          <span className="source-name">Planilla</span>
          <span className="grow">
            {TRAFFIC_LIGHT_STATUS_LABELS[sheetGroup.statusKind]} · {sheetGroup.reports.length} reporte{sheetGroup.reports.length === 1 ? "" : "s"} · último {formatClockTime(sheetGroup.latestAt)}
          </span>
          <Icon name="chevron-right" size={14} />
        </button>
      )}
      {controller && (
        <button type="button" className="source-line" onClick={() => onOpen?.({ kind: "controller", identifier: controller.identifier })}>
          <span className="source-name">Omnia</span>
          <span className="grow">
            Controlador {controller.shortNumber} · <strong style={{ color: controller.isAlarm ? controllerStatusTextColor(controller.status) : "#16a34a" }}>{controller.status}</strong>
          </span>
          <Icon name="chevron-right" size={14} />
        </button>
      )}
      {wazeFaults.length > 0 && (
        <div className="source-line">
          <span className="source-name">Waze</span>
          <span className="grow">
            {wazeFaults.length} reporte{wazeFaults.length === 1 ? "" : "s"} de falla · desde {formatClockTime(earliestFault)}
          </span>
        </div>
      )}
    </div>
  );
}
