// Right drawer: every notification of the map in one place, shared by all operators. The chips at the top
// pick the tab: "Recientes" (a tab of its own), then "Todo" and one per source (Waze / Semáforos / Sensores; Omnia has its own drawer, src/components/OmniaDrawer.tsx,
// and its controllers out of "On" are also in "Recientes").
// "Recientes" is this operator's own inbox: every current notification of every source (Waze events, open traffic-light reports, down sensors,
// controllers out of "On", camera buses on their way to an incident nobody marked, slow traffic when its switch is on), newest first, until the operator clears it with "Listo" or "Limpiar todo". Clearing
// is personal, kept in this browser only (src/hooks/useClearedRecents.ts), and changes nothing for others. "Todo"
// holds one folding section per source (all open at first), with the same filters as each source's own tab. The row
// of whatever was opened last is highlighted. Traffic-light rows carry tags for the other sources of the same
// problem (sheet, Omnia, Waze; src/trafficLights/incidentSources.ts).
//
// Waze: the accidents and stopped vehicles in the Waze feed right now (App passes only the active ones; there is
// no history). They come from the backend (useSharedState polls it), so every operator sees the same list and
// the same reviews.
//
// Review filters (Pendientes / Vistos / No ubicables) make it easy to see what still needs eyes.
// Clicking a row asks App to fly the map there and open the popup with the review buttons.
//
// Semáforos and Sensores: two more lists that every operator sees alike, because they come from shared sources:
// the open traffic-light reports of today and last night (the intake sheet, useTrafficLightReports) and the
// Acyclica sensors that are down right now (useSensorStatus). They are the same things that raise notices.

import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { ControllerMarks, TrackedEvent, EventViewer } from "../../shared/types";
import type { ConnectionState } from "../hooks/useSharedState";
import type { UpdateSettings, UserSettings } from "../settings";
import type { TrafficLightReport } from "../trafficLights/useTrafficLightReports";
import type { TrafficLightMarkState } from "../trafficLights/resolution";
import type { AcyclicaSensor } from "../sensors/useSensorStatus";
import type { OmniaController } from "../controllers/useControllerStatus";
import { isDownController } from "../busCameras/downControllers";
import { isOwnPoint } from "../busCameras/ownPointIdentifier";
import type { BusNotice } from "../busCameras/useBusNotices";
import type { VideoNotice } from "../busCameras/useVideoNotices";
import { describeSlowTraffic, type SlowTrafficNotice } from "../waze/useSlowTrafficNotices";
import { BusNoticeBadges } from "./BusNoticeBadges";
import { ControllerRow } from "./OmniaDrawer";
import { SENSOR_COLORS, TRAFFIC_LIGHT_COLORS } from "../map/mapLayers";
import { Icon } from "../icons";
import { describeEvent, firstNameOf, formatClockTime, formatTimeAgo } from "../format";
import type { LatitudeLongitude } from "../../shared/types";
import { formatDistance } from "../busCameras/useBusCameras";
import type { ApproachingCameraBus } from "../busCameras/useIncidentApproaches";
import type { MapSelection } from "../map/MapView";
import type { TrafficLightSources } from "../trafficLights/incidentSources";
import { trafficLightGroupIdentifier } from "../trafficLights/useTrafficLightReports";
import { useRevealOnOpen } from "../hooks/useRevealOnOpen";
import { incidentIdentifiersOf } from "../waze/eventGroups";
import { recentKeys, type ClearedRecentsState } from "../hooks/useClearedRecents";

type NotificationSource = "recent" | "all" | "waze" | "trafficLights" | "sensors";
type ReviewFilter = "all" | "pending" | "confirmed" | "not_found";

interface AlertsDrawerProps {
  isOpen: boolean;
  trackedEvents: TrackedEvent[];
  unreadIdentifiers: Set<string>;
  connectionState: ConnectionState;
  onlineUserNames: string[];
  settings: UserSettings;
  updateSettings: UpdateSettings;
  onClose: () => void;
  onOpenEvent: (trackedEvent: TrackedEvent) => void;
  now: number;
  // Open traffic-light reports of today and last night; empty while the "Semáforos" switch is off.
  trafficLightReports: TrafficLightReport[];
  // True while the app is looking up the places of new reports (useTrafficLightReports).
  isLookingUpTrafficLightPlaces: boolean;
  onOpenTrafficLight: (report: TrafficLightReport) => void;
  removedTrafficLightKeys: string[];
  onMarkTrafficLights: (keys: string[], state: TrafficLightMarkState) => void;
  // Sensors without data right now (the ignored ones are left out).
  downSensors: AcyclicaSensor[];
  onOpenSensor: (sensor: AcyclicaSensor) => void;
  // Omnia controllers not "On" right now, listed only in "Recientes".
  downControllers: OmniaController[];
  // The camera buses on their way to each incident, nearest first (src/busCameras/useIncidentApproaches.ts): "OTTO disponible".
  busesByIncident: Map<string, ApproachingCameraBus[]>;
  // Camera buses on their way to an incident that nobody marked, listed only in "Recientes".
  busNotices: BusNotice[];
  onOpenBusNotice: (notice: BusNotice) => void;
  // The first video of each incident marked "No ubicable", listed only in "Recientes".
  videoNotices: VideoNotice[];
  onOpenVideoNotice: (notice: VideoNotice) => void;
  // Slow traffic ("Avisar demoras"), listed only in "Recientes"; empty while no level is chosen.
  slowTrafficNotices: SlowTrafficNotice[];
  onOpenSlowTraffic: (notice: SlowTrafficNotice) => void;
  // The reminder to sign in to OTTO, in "Recientes" once its announcement was seen (settings.ottoUpdateSeenAt) and while
  // nobody is signed in.
  isSignedInToOtto: boolean;
  onOpenOttoReminder: () => void;
  // Its "Listo": points out where the sign-in is.
  onClearOttoReminder: () => void;
  // Operators' On / Off / opened marks, shown as a tag on the controller rows.
  controllerMarks: ControllerMarks;
  onOpenController: (controller: OmniaController) => void;
  // The other sources of a traffic-light problem at a point (src/trafficLights/incidentSources.ts), for the row tags.
  trafficLightSourcesAt: (coordinates: LatitudeLongitude) => TrafficLightSources;
  // What was opened last anywhere in the app; its row is highlighted.
  lastOpened: MapSelection | null;
  // This operator's "Recientes" inbox: what they already cleared.
  clearedRecents: ClearedRecentsState;
}

// Which review bucket an event falls in.
function reviewBucket(trackedEvent: TrackedEvent): Exclude<ReviewFilter, "all"> {
  return trackedEvent.review?.status ?? "pending";
}

const FILTER_OPTIONS: Array<{ value: ReviewFilter; label: string; color: string }> = [
  { value: "all", label: "Todos", color: "var(--adg-fg)" },
  { value: "pending", label: "Pendientes", color: "var(--review-pending)" },
  { value: "confirmed", label: "Vistos", color: "var(--review-confirmed)" },
  { value: "not_found", label: "No ubicables", color: "var(--review-not-found)" },
];

const OTTO_REMINDER_KEY: string = recentKeys.news("otto");

export function AlertsDrawer(props: AlertsDrawerProps): ReactElement {
  const [chosenSource, setSource] = useState<NotificationSource>("recent");
  const source: NotificationSource = chosenSource;
  // Opens on "Pendientes": what still needs someone to look at it on the cameras.
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("pending");
  const { settings, updateSettings } = props;

  // Only the kinds this user follows; the server still tracks both for everybody.
  const watchedEvents: TrackedEvent[] = useMemo(
    () => props.trackedEvents.filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? settings.watchAccidents : settings.watchStopped)),
    [props.trackedEvents, settings.watchAccidents, settings.watchStopped],
  );
  const wazeEvents: TrackedEvent[] = useMemo(
    () => [...watchedEvents].sort((first, second) => second.publishedAt - first.publishedAt),
    [watchedEvents],
  );

  const countsByFilter: Record<ReviewFilter, number> = useMemo(() => {
    const counts: Record<ReviewFilter, number> = { all: wazeEvents.length, pending: 0, confirmed: 0, not_found: 0 };
    wazeEvents.forEach((trackedEvent: TrackedEvent) => counts[reviewBucket(trackedEvent)]++);
    return counts;
  }, [wazeEvents]);

  const visibleEvents: TrackedEvent[] = reviewFilter === "all" ? wazeEvents : wazeEvents.filter((trackedEvent: TrackedEvent) => reviewBucket(trackedEvent) === reviewFilter);

  const isOnline: boolean = props.connectionState === "online";
  // Traffic-light notices arrive even with the map layer off, so they are always counted and listed here.
  const trafficLightCount: number = props.trafficLightReports.length;
  // "Recientes" counts what is left in this operator's inbox (filled in below, once it is built); "Todo" adds up
  // what each source's tab counts.
  const sourceOptions: Array<{ value: NotificationSource; label: string; count: number }> = [
    { value: "recent", label: "Recientes", count: 0 },
    { value: "all", label: "Todo", count: countsByFilter.pending + trafficLightCount + props.downSensors.length },
    { value: "waze", label: "Waze", count: countsByFilter.pending },
    { value: "trafficLights", label: "Semáforos", count: trafficLightCount },
    { value: "sensors", label: "Sensores", count: props.downSensors.length },
  ];
  const showsWaze: boolean = source === "all" || source === "waze";
  const showsTrafficLights: boolean = source === "all" || source === "trafficLights";
  const showsSensors: boolean = source === "all" || source === "sensors";
  // In "Todo" every section folds; a single source shows its section open.
  const isFoldable: boolean = source === "all";
  const sectionProps = { settings, updateSettings, isFoldable };

  // The row of what was opened last (on the map, in this drawer or from a toast) is highlighted.
  const lastOpened: MapSelection | null = props.lastOpened;
  const isEventLastOpened = (trackedEvent: TrackedEvent): boolean =>
    Boolean(lastOpened && (lastOpened.kind === "alert" || lastOpened.kind === "event") && (trackedEvent.memberIdentifiers ?? [trackedEvent.identifier]).includes(lastOpened.identifier));
  const isReportLastOpened = (report: TrafficLightReport): boolean =>
    Boolean(lastOpened?.kind === "trafficLight" && report.place?.coordinates && trafficLightGroupIdentifier(report.place.coordinates) === lastOpened.identifier);
  const isSensorLastOpened = (sensor: AcyclicaSensor): boolean => lastOpened?.kind === "sensor" && lastOpened.identifier === String(sensor.identifier);

  // Sensors and traffic-light reports have no read state of their own: a row counts as new when it
  // was not in the inbox the last time the drawer closed (the first opening only sets the baseline). New rows get
  // the same teal edge as unread events, including those that arrive while the drawer is open.
  const knownKeysReference = useRef<Set<string> | null>(null);
  const wasOpenReference = useRef<boolean>(false);
  const isNewKey = (key: string): boolean => knownKeysReference.current !== null && !knownKeysReference.current.has(key);

  const renderEvent = (trackedEvent: TrackedEvent): ReactElement => (
    <EventRow
      key={`waze:${trackedEvent.identifier}`}
      trackedEvent={trackedEvent}
      isUnread={props.unreadIdentifiers.has(trackedEvent.identifier)}
      isLastOpened={isEventLastOpened(trackedEvent)}
      now={props.now}
      nearestBus={props.busesByIncident.get(trackedEvent.identifier)?.[0]}
      onOpen={() => props.onOpenEvent(trackedEvent)}
    />
  );
  // In "Recientes" the row has no "Quitar" of its own: the inbox's "Listo" stands next to it instead.
  const renderReport = (report: TrafficLightReport, isInInbox: boolean = false): ReactElement => (
    <TrafficLightRow
      key={`tl:${report.key}`}
      report={report}
      sources={report.place?.coordinates ? props.trafficLightSourcesAt(report.place.coordinates) : null}
      isLookingUpPlaces={props.isLookingUpTrafficLightPlaces}
      isLastOpened={isReportLastOpened(report)}
      isNew={isNewKey(recentKeys.trafficLight(report.key))}
      now={props.now}
      onOpen={() => props.onOpenTrafficLight(report)}
      onRemove={isInInbox ? undefined : () => props.onMarkTrafficLights([report.key], "hidden")}
    />
  );
  const renderSensor = (sensor: AcyclicaSensor): ReactElement => (
    <SensorRow key={`sensor:${sensor.identifier}`} sensor={sensor} isNew={isNewKey(recentKeys.sensor(sensor.identifier, sensor.lastReport))} isLastOpened={isSensorLastOpened(sensor)} now={props.now} onOpen={() => props.onOpenSensor(sensor)} />
  );
  const renderController = (controller: OmniaController): ReactElement => (
    <ControllerRow
      key={`controller:${controller.identifier}`}
      controller={controller}
      mark={props.controllerMarks[controller.identifier]}
      isNew={isNewKey(recentKeys.controller(controller.identifier, controller.status))}
      sources={props.trafficLightSourcesAt(controller.coordinates)}
      isLastOpened={lastOpened?.kind === "controller" && lastOpened.identifier === controller.identifier}
      now={props.now}
      onOpen={() => props.onOpenController(controller)}
    />
  );
  // "Recientes": this operator's inbox, every current notification of every source not cleared yet, newest first.
  const { isCleared, clear: clearRecents } = props.clearedRecents;
  // A Waze incident is cleared when any of its reports was, so one that Waze sends again does not come back.
  const wazeKeysOf = (trackedEvent: TrackedEvent): string[] => incidentIdentifiersOf(trackedEvent, trackedEvent.identifier).map(recentKeys.waze);
  const currentItems: Array<{ key: string; incidentKeys?: string[]; time: number; element: ReactElement; onDone?: () => void }> = [
    // An incident anyone already marked "Visto" or "No ubicable" leaves every inbox by itself; "Deshacer" brings
    // it back.
    ...wazeEvents
      .filter((trackedEvent: TrackedEvent) => !trackedEvent.review)
      .map((trackedEvent: TrackedEvent) => ({ key: recentKeys.waze(trackedEvent.identifier), incidentKeys: wazeKeysOf(trackedEvent), time: trackedEvent.publishedAt || trackedEvent.firstSeenAt, element: renderEvent(trackedEvent) })),
    ...props.trafficLightReports.map((report: TrafficLightReport) => ({ key: recentKeys.trafficLight(report.key), time: report.reportedAt, element: renderReport(report, true) })),
    ...props.downSensors.map((sensor: AcyclicaSensor) => ({ key: recentKeys.sensor(sensor.identifier, sensor.lastReport), time: sensor.lastReport ?? 0, element: renderSensor(sensor) })),
    ...props.downControllers.map((controller: OmniaController) => ({ key: recentKeys.controller(controller.identifier, controller.status), time: controller.alarmSince ?? controller.lastReportedAt ?? 0, element: renderController(controller) })),
    ...props.busNotices.map((notice: BusNotice) => ({ key: notice.keys[0], incidentKeys: notice.keys, time: notice.createdAt, element: <BusNoticeRow notice={notice} isNew={isNewKey(notice.keys[0])} now={props.now} onOpen={() => props.onOpenBusNotice(notice)} /> })),
    ...props.videoNotices.map((notice: VideoNotice) => ({ key: notice.keys[0], incidentKeys: notice.keys, time: notice.createdAt, element: <VideoNoticeRow notice={notice} isNew={isNewKey(notice.keys[0])} now={props.now} onOpen={() => props.onOpenVideoNotice(notice)} /> })),
    ...props.slowTrafficNotices.map((notice: SlowTrafficNotice) => ({ key: notice.key, time: notice.createdAt, element: <SlowTrafficRow notice={notice} isNew={isNewKey(notice.key)} isLastOpened={lastOpened?.kind === notice.selection.kind && lastOpened.identifier === notice.selection.identifier} now={props.now} onOpen={() => props.onOpenSlowTraffic(notice)} /> })),
    ...(settings.ottoUpdateSeenAt && !props.isSignedInToOtto ? [{ key: OTTO_REMINDER_KEY, time: settings.ottoUpdateSeenAt, element: <OttoReminderRow isNew={isNewKey(OTTO_REMINDER_KEY)} onOpen={props.onOpenOttoReminder} />, onDone: props.onClearOttoReminder }] : []),
  ];
  const recentItems = currentItems
    .filter((item) => !(item.incidentKeys ?? [item.key]).some(isCleared))
    .sort((first, second) => second.time - first.time);
  sourceOptions[0].count = recentItems.length;
  // A report that joins a cleared incident is cleared too, so it stays cleared when the earlier reports are gone.
  useEffect(() => {
    clearRecents(
      wazeEvents
        .map((trackedEvent: TrackedEvent) => incidentIdentifiersOf(trackedEvent, trackedEvent.identifier).map(recentKeys.waze))
        .filter((keys: string[]) => keys.some(isCleared))
        .flat()
        .filter((key: string) => !isCleared(key)),
    );
  }, [wazeEvents, isCleared, clearRecents]);

  // Baseline on the first opening, then a snapshot every time the drawer closes (see isNewKey above).
  const recentKeysSignature: string = recentItems.map((item) => item.key).join("|");
  useEffect(() => {
    const currentKeys: Set<string> = new Set(recentKeysSignature ? recentKeysSignature.split("|") : []);
    if (props.isOpen && !wasOpenReference.current && knownKeysReference.current === null) knownKeysReference.current = currentKeys;
    if (!props.isOpen && wasOpenReference.current) knownKeysReference.current = currentKeys;
    wasOpenReference.current = props.isOpen;
  }, [props.isOpen, recentKeysSignature]);

  return (
    <aside className={`side-panel right ${props.isOpen ? "" : "is-hidden"}`} aria-label="Alertas" aria-hidden={!props.isOpen}>
      <header className="panel-header">
        <div className="grow">
          <h2 className="split-title">Notificaciones</h2>
          <div className="online-strip" title={props.onlineUserNames.join(", ")}>
            <span className={`online-dot ${isOnline ? "" : "is-offline"}`} />
            {isOnline
              ? `${props.onlineUserNames.length} en línea${props.onlineUserNames.length ? ": " + props.onlineUserNames.map(firstNameOf).join(", ") : ""}`
              : props.connectionState === "connecting" ? "Conectando…" : "Sin conexión, reintentando…"}
          </div>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Cerrar" aria-label="Cerrar alertas" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>

      <div className="panel-scroll">
        <section className="panel-section source-section">
          <div className="filter-chips" role="tablist" aria-label="Origen de las notificaciones">
            {sourceOptions.map((option) => (
              <button key={option.value} role="tab" aria-selected={source === option.value} className={`filter-chip ${source === option.value ? "is-on" : ""}`} onClick={() => setSource(option.value)}>
                {option.label} <span className="count">{option.count}</span>
              </button>
            ))}
          </div>
        </section>

        {source === "recent" && (
          <DrawerSection sectionKey="recent" title="Recientes" count={recentItems.length} {...sectionProps} isFoldable={false}>
            <div className="recent-tools">
              <span className="small muted grow">Tu bandeja, solo en este navegador. Marcá cada aviso como listo hasta dejarla vacía.</span>
              {recentItems.length > 1 && (
                <button className="text-link small" onClick={() => clearRecents(recentItems.flatMap((item) => item.incidentKeys ?? [item.key]))}>
                  Limpiar todo
                </button>
              )}
            </div>
            {recentItems.length === 0 ? (
              <div className="small muted drawer-empty">Estás al día: no quedan avisos en tu bandeja.</div>
            ) : (
              recentItems.map((item) => (
                <div key={item.key} className="removable-row recent-row">
                  {item.element}
                  <button className="recent-done" onClick={() => { clearRecents(item.incidentKeys ?? [item.key]); item.onDone?.(); }} title="Quitar de tu bandeja (solo en este navegador; no cambia nada para los demás)" aria-label="Marcar como listo">
                    <Icon name="check" size={14} />
                    Listo
                  </button>
                </div>
              ))
            )}
          </DrawerSection>
        )}

        {showsWaze && (
          <DrawerSection sectionKey="waze" title="Waze · accidentes y vehículos detenidos" count={countsByFilter.pending} {...sectionProps}>
            <div className="filter-chips drawer-filters">
              {FILTER_OPTIONS.map((option) => (
                <button key={option.value} className={`filter-chip ${reviewFilter === option.value ? "is-on" : ""}`} onClick={() => setReviewFilter(option.value)}>
                  <span className="swatch" style={{ background: option.color }} />
                  {option.label} <span className="count">{countsByFilter[option.value]}</span>
                </button>
              ))}
            </div>
            {visibleEvents.length === 0 ? <div className="small muted drawer-empty">Sin accidentes ni vehículos detenidos ahora.</div> : visibleEvents.map(renderEvent)}
          </DrawerSection>
        )}

        {showsTrafficLights && (
          <DrawerSection sectionKey="trafficLights" title="Semáforos · hoy y anoche" count={trafficLightCount} {...sectionProps}>
            {props.trafficLightReports.length === 0 ? <div className="small muted drawer-empty">Sin reportes abiertos.</div> : props.trafficLightReports.map((report: TrafficLightReport) => renderReport(report))}
            {props.removedTrafficLightKeys.length > 0 && (
              <button className="text-link drawer-empty" onClick={() => props.onMarkTrafficLights(props.removedTrafficLightKeys, "auto")}>
                Mostrar quitados ({props.removedTrafficLightKeys.length})
              </button>
            )}
          </DrawerSection>
        )}

        {showsSensors && (
          <DrawerSection sectionKey="sensors" title="Sensores Acyclica caídos" count={props.downSensors.length} {...sectionProps}>
            {props.downSensors.length === 0 ? <div className="small muted drawer-empty">Todos los sensores reportan.</div> : props.downSensors.map(renderSensor)}
          </DrawerSection>
        )}

      </div>
    </aside>
  );
}


interface DrawerSectionProps {
  sectionKey: string;
  title: string;
  count: number;
  isFoldable: boolean;
  settings: UserSettings;
  updateSettings: UpdateSettings;
  children: ReactNode;
}

// One source's list. In "Todo" its title folds it (remembered in settings.collapsedDrawerSections, all open at
// first) and opening it scrolls it into view; under a single source chip it is always open.
function DrawerSection({ sectionKey, title, count, isFoldable, settings, updateSettings, children }: DrawerSectionProps): ReactElement {
  const isCollapsed: boolean = isFoldable && settings.collapsedDrawerSections.includes(sectionKey);
  const sectionReference = useRevealOnOpen<HTMLElement>(!isCollapsed);
  const toggle = (): void =>
    updateSettings({
      collapsedDrawerSections: isCollapsed ? settings.collapsedDrawerSections.filter((key: string) => key !== sectionKey) : [...settings.collapsedDrawerSections, sectionKey],
    });
  return (
    <section className={`drawer-section ${isCollapsed ? "is-collapsed" : ""}`} ref={sectionReference}>
      {isFoldable ? (
        <button type="button" className="section-toggle drawer-section-title" onClick={toggle} aria-expanded={!isCollapsed}>
          <span className="eyebrow grow">
            {title} <span className="count">{count}</span>
          </span>
          <Icon name="chevron-down" size={16} className="section-chevron" />
        </button>
      ) : (
        <div className="drawer-section-title eyebrow">
          {title} <span className="count">{count}</span>
        </div>
      )}
      {!isCollapsed && children}
    </section>
  );
}

// Short tags for the other sources of a traffic-light problem ("Omnia: Oscuro", "Planilla", "Waze 2").
export function SourceTags({ sources, current }: { sources: TrafficLightSources | null; current: "sheet" | "controller" }): ReactElement | null {
  if (!sources) return null;
  return (
    <>
      {current !== "sheet" && sources.sheetGroup && <span className="tag is-source">Planilla · {TRAFFIC_LIGHT_STATUS_TEXT[sources.sheetGroup.statusKind]}</span>}
      {current !== "controller" && sources.controller && <span className="tag is-source">Omnia · {sources.controller.status}</span>}
      {sources.wazeFaults.length > 0 && <span className="tag is-source">Waze · {sources.wazeFaults.length}</span>}
    </>
  );
}

const TRAFFIC_LIGHT_STATUS_TEXT: Record<TrafficLightReport["statusKind"], string> = { new: "nuevo", in_progress: "en gestión", resolved: "solucionado" };

interface TrafficLightRowProps {
  report: TrafficLightReport;
  isNew: boolean;
  sources: TrafficLightSources | null;
  isLookingUpPlaces: boolean;
  isLastOpened: boolean;
  now: number;
  onOpen: () => void;
  // "Quitar" (the sheet does not change); left out in "Recientes", which has its own "Listo".
  onRemove?: () => void;
}

function TrafficLightRow({ report, isNew, sources, isLookingUpPlaces, isLastOpened, now, onOpen, onRemove }: TrafficLightRowProps): ReactElement {
  return (
    <div className="removable-row">
      <button className={`event-row ${isNew ? "is-unread" : ""} ${isLastOpened ? "is-last-opened" : ""}`} onClick={onOpen} disabled={!report.place?.coordinates} title={report.place?.coordinates ? "Ver en el mapa" : "Todavía sin ubicar en el mapa"}>
        <span className="event-badge" style={{ ["--pin-color" as string]: TRAFFIC_LIGHT_COLORS[report.statusKind] }}>
          <Icon name="traffic-light" size={16} strokeWidth={2} />
        </span>
        <div className="grow">
          <div className="event-title">{report.reason || "Semáforo"} · {report.place?.label || report.locationText || "sin ubicación"}</div>
          <div className="event-meta">
            Reportado {formatClockTime(report.reportedAt)} · {formatTimeAgo(report.reportedAt, now)}
          </div>
          <div className="event-tags">
            <span className={`tag ${report.statusKind === "new" ? "is-pending" : ""}`}>{report.status || "Sin gestión"}</span>
            {report.seen && report.statusKind !== "resolved" && (
              <span className="tag is-confirmed" title={`Visto por ${report.seen.by || "alguien"} ${formatClockTime(report.seen.at)}`}>
                <Icon name="eye" size={12} />
                Visto
              </span>
            )}
            {report.solvedNote && <span className="tag">{report.solvedNote}</span>}
            {!report.place?.coordinates && <span className="tag">{report.place ? "Sin ubicar" : isLookingUpPlaces ? "Buscando ubicación" : "Servicio de direcciones sin respuesta"}</span>}
            {report.place?.confidence === "doubtful" && <span className="tag">Ubicación dudosa</span>}
            <SourceTags sources={sources} current="sheet" />
          </div>
        </div>
      </button>
      {onRemove && (
        <button className="icon-button" onClick={onRemove} title="Quitar este aviso (la planilla no cambia)" aria-label="Quitar este aviso">
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}

function SensorRow({ sensor, isNew, isLastOpened, now, onOpen }: { sensor: AcyclicaSensor; isNew: boolean; isLastOpened: boolean; now: number; onOpen: () => void }): ReactElement {
  return (
    <button className={`event-row ${isNew ? "is-unread" : ""} ${isLastOpened ? "is-last-opened" : ""}`} onClick={onOpen} title="Ver en el mapa">
      <span className="event-badge is-sensor" style={{ ["--pin-color" as string]: SENSOR_COLORS.down }}>
        <Icon name="wifi-off" size={16} strokeWidth={2} />
      </span>
      <div className="grow">
        <div className="event-title">{sensor.name}</div>
        <div className="event-meta">{sensor.lastReport ? `Último dato ${formatClockTime(sensor.lastReport)} · ${formatTimeAgo(sensor.lastReport, now)}` : "Nunca reportó"}</div>
        <div className="event-tags">
          <span className="tag is-not-found">Caído</span>
        </div>
      </div>
    </button>
  );
}

// A camera bus that will pass by an incident or a controller nobody marked, or by a point of the operator.
function BusNoticeRow({ notice, isNew, now, onOpen }: { notice: BusNotice; isNew: boolean; now: number; onOpen: () => void }): ReactElement {
  return (
    <button className={`event-row ${isNew ? "is-unread" : ""}`} onClick={onOpen} title={isDownController(notice.incident.identifier) ? "Abrir el controlador y la cámara del bus" : "Abrir el incidente y la cámara del bus"}>
      <BusNoticeBadges notice={notice} />
      <div className="grow">
        <div className="event-title">Bus a {notice.distance} · {describeEvent(notice.incident)}</div>
        <div className="event-meta">{notice.busLabel} · {notice.route} · avisado {formatTimeAgo(notice.createdAt, now)}</div>
        <div className="event-tags">
          <span className="tag is-pending">{isOwnPoint(notice.incident.identifier) ? "Mi punto" : isDownController(notice.incident.identifier) ? "Sin marcar" : "Pendiente"}</span>
          <span className="tag is-source">Ver cámara</span>
        </div>
      </div>
    </button>
  );
}

// An incident marked "No ubicable" that a bus recorded afterwards.
function VideoNoticeRow({ notice, isNew, now, onOpen }: { notice: VideoNotice; isNew: boolean; now: number; onOpen: () => void }): ReactElement {
  return (
    <button className={`event-row ${isNew ? "is-unread" : ""}`} onClick={onOpen} title="Abrir el incidente y sus grabaciones">
      <BusNoticeBadges notice={notice} />
      <div className="grow">
        <div className="event-title">Un bus lo grabó · {describeEvent(notice.incident)}</div>
        <div className="event-meta">{notice.recording.busLabel} · {notice.recording.route} · grabado {formatTimeAgo(notice.createdAt, now)}</div>
        <div className="event-tags">
          <span className="tag is-not-found">No ubicable</span>
          <span className="tag is-source">Ver grabación</span>
        </div>
      </div>
    </button>
  );
}

// The reminder to sign in to OTTO.
function OttoReminderRow({ isNew, onOpen }: { isNew: boolean; onOpen: () => void }): ReactElement {
  return (
    <button className={`event-row ${isNew ? "is-unread" : ""}`} onClick={onOpen} title="Ir a Buses OTTO en el panel izquierdo">
      <span className="event-badge" style={{ ["--pin-color" as string]: "#7c3aed" }}>
        <Icon name="bus" size={16} strokeWidth={2} />
      </span>
      <div className="grow">
        <div className="event-title">Recordá iniciar sesión en OTTO</div>
        <div className="event-meta">Prendé “Buses OTTO” en el panel izquierdo; podés usar tu propia cuenta. Así vas a aprovechar al máximo el monitoreo de colectivos.</div>
        <div className="event-tags">
          <span className="tag is-source">Iniciar sesión</span>
        </div>
      </div>
    </button>
  );
}

// A congestion or a driver's report of slow traffic.
function SlowTrafficRow({ notice, isNew, isLastOpened, now, onOpen }: { notice: SlowTrafficNotice; isNew: boolean; isLastOpened: boolean; now: number; onOpen: () => void }): ReactElement {
  return (
    <button className={`event-row ${isNew ? "is-unread" : ""} ${isLastOpened ? "is-last-opened" : ""}`} onClick={onOpen} title="Ver en el mapa">
      <span className="event-badge" style={{ ["--pin-color" as string]: notice.color }}>
        <Icon name="turtle" size={16} strokeWidth={2} />
      </span>
      <div className="grow">
        <div className="event-title">{describeSlowTraffic(notice)}</div>
        <div className="event-meta">{notice.detail} · avisado {formatTimeAgo(notice.createdAt, now)}</div>
      </div>
    </button>
  );
}

interface EventRowProps {
  trackedEvent: TrackedEvent;
  isUnread: boolean;
  isLastOpened: boolean;
  now: number;
  // The nearest camera bus on its way to it, if any.
  nearestBus?: ApproachingCameraBus;
  onOpen: () => void;
}

// One event in the list: badge with the same ring as the map pin, title, times and status tags.
function EventRow({ trackedEvent, isUnread, isLastOpened, nearestBus, now, onOpen }: EventRowProps): ReactElement {
  const review = trackedEvent.review;
  // Same ring as the map pin: the review decision wins, then light blue once someone opened the event.
  const viewers: EventViewer[] = trackedEvent.viewers ?? [];
  const ringClass: string =
    review?.status === "confirmed" ? "is-confirmed" : review?.status === "not_found" ? "is-not-found" : viewers.length > 0 ? "is-viewed" : "";
  return (
    <button className={`event-row ${isUnread ? "is-unread" : ""} ${trackedEvent.isActive ? "" : "is-ended"} ${isLastOpened ? "is-last-opened" : ""}`} onClick={onOpen}>
      <span className={`event-badge ${ringClass}`} style={{ ["--pin-color" as string]: trackedEvent.color }}>
        <Icon name={trackedEvent.iconName} size={16} strokeWidth={2} />
      </span>
      <div className="grow">
        <div className="event-title">{describeEvent(trackedEvent)}</div>
        <div className="event-meta">
          Reportado {formatClockTime(trackedEvent.publishedAt || trackedEvent.firstSeenAt)} · {formatTimeAgo(trackedEvent.publishedAt || trackedEvent.firstSeenAt, now)}
          {trackedEvent.city ? ` · ${trackedEvent.city}` : ""}
        </div>
        <div className="event-tags">
          {(trackedEvent.memberIdentifiers?.length ?? 1) > 1 && <span className="tag" title="Reportes similares combinados en uno">{trackedEvent.memberIdentifiers?.length} reportes</span>}
          {/* Only the state: who and when are in "Detalle", and here for the mouse. */}
          {review ? (
            <span className={`tag ${review.status === "confirmed" ? "is-confirmed" : "is-not-found"}`} title={`Por ${review.reviewerName} ${formatClockTime(review.reviewedAt)}`}>
              <Icon name={review.status === "confirmed" ? "eye" : "eye-off"} size={12} />
              {review.status === "confirmed" ? "Visto" : "No ubicable"}
            </span>
          ) : (
            <span className="tag is-pending">Pendiente</span>
          )}
          {!review && viewers.length > 0 && (
            <span className="tag is-viewed" title={`Por ${viewers.map((viewer: EventViewer) => viewer.userName).join(", ")}`}>
              <Icon name="eye" size={12} />
              Abierto
            </span>
          )}
          {trackedEvent.isActive && nearestBus && (
            <span className="tag is-bus" title={`${nearestBus.bus.busNumber} va hacia el punto, a ${formatDistance(nearestBus.distanceLeft)}`}>
              <Icon name="bus" size={12} />
              OTTO disponible
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

interface ToggleRowProps {
  label: string;
  meta?: string;
  // Shown as "con error" in the place of `meta`, with this text on hover.
  problem?: string;
  isChecked: boolean;
  onChange: (isChecked: boolean) => void;
}

// A labelled on/off switch, also used by the sidebar.
export function ToggleRow({ label, meta, problem, isChecked, onChange }: ToggleRowProps): ReactElement {
  return (
    <label className="toggle-row">
      <span className="grow">{label}</span>
      {problem ? <span className="meta is-error" title={problem}>con error</span> : meta && <span className="meta">{meta}</span>}
      <span className="switch">
        <input type="checkbox" checked={isChecked} onChange={(changeEvent) => onChange(changeEvent.target.checked)} />
        <span />
      </span>
    </label>
  );
}
