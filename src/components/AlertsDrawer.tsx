// Right drawer: every notification of the map in one place, shared by all operators. The chips at the top
// pick the source (Todo / Waze / Semáforos / Sensores).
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

import { useMemo, useState, type ReactElement } from "react";
import type { TrackedEvent, EventViewer } from "../../shared/types";
import type { ConnectionState } from "../hooks/useSharedState";
import type { UpdateSettings, UserSettings } from "../settings";
import type { TrafficLightReport } from "../trafficLights/useTrafficLightReports";
import type { TrafficLightMarkState } from "../trafficLights/resolution";
import type { AcyclicaSensor } from "../sensors/useSensorStatus";
import type { OmniaController } from "../controllers/useControllerStatus";
import { SENSOR_COLORS, TRAFFIC_LIGHT_COLORS, controllerStatusColor } from "../map/mapLayers";
import { Icon } from "../icons";
import { describeEvent, formatClockTime, formatTimeAgo } from "../format";

type NotificationSource = "all" | "waze" | "trafficLights" | "sensors" | "controllers";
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
  onEnableBrowserNotifications: () => void;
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
  // Omnia controllers not "On" right now; null while "Controladores Omnia" is off (the tab is hidden then).
  alarmedControllers: OmniaController[] | null;
  onOpenController: (controller: OmniaController) => void;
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

export function AlertsDrawer(props: AlertsDrawerProps): ReactElement {
  const [chosenSource, setSource] = useState<NotificationSource>("all");
  // The "Omnia" tab disappears when its monitoring is switched off; fall back to "Todo" then.
  const source: NotificationSource = chosenSource === "controllers" && !props.alarmedControllers ? "all" : chosenSource;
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
  const controllerCount: number = props.alarmedControllers?.length ?? 0;
  const sourceOptions: Array<{ value: NotificationSource; label: string; count: number }> = [
    { value: "all", label: "Todo", count: countsByFilter.pending + trafficLightCount + props.downSensors.length + controllerCount },
    { value: "waze", label: "Waze", count: countsByFilter.pending },
    { value: "trafficLights", label: "Semáforos", count: trafficLightCount },
    { value: "sensors", label: "Sensores", count: props.downSensors.length },
    ...(props.alarmedControllers ? [{ value: "controllers" as const, label: "Omnia", count: controllerCount }] : []),
  ];
  const showsControllers: boolean = props.alarmedControllers !== null && (source === "all" || source === "controllers");
  const showsWaze: boolean = source === "all" || source === "waze";
  const showsTrafficLights: boolean = source === "all" || source === "trafficLights";
  const showsSensors: boolean = source === "all" || source === "sensors";

  return (
    <aside className={`side-panel right ${props.isOpen ? "" : "is-hidden"}`} aria-label="Alertas" aria-hidden={!props.isOpen}>
      <header className="panel-header">
        <div className="grow">
          <h2 className="split-title">Notificaciones</h2>
          <div className="online-strip" title={props.onlineUserNames.join(", ")}>
            <span className={`online-dot ${isOnline ? "" : "is-offline"}`} />
            {isOnline
              ? `${props.onlineUserNames.length} en línea${props.onlineUserNames.length ? ": " + props.onlineUserNames.join(", ") : ""}`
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

        {showsWaze && (
          <>
        <section className="panel-section">
          <div className="eyebrow" style={{ marginBottom: 8 }}>Waze · accidentes y vehículos detenidos activos</div>
          <div className="filter-chips">
            {FILTER_OPTIONS.map((option) => (
              <button key={option.value} className={`filter-chip ${reviewFilter === option.value ? "is-on" : ""}`} onClick={() => setReviewFilter(option.value)}>
                <span className="swatch" style={{ background: option.color }} />
                {option.label} <span className="count">{countsByFilter[option.value]}</span>
              </button>
            ))}
          </div>
        </section>

        {visibleEvents.length === 0 ? (
          <div className="empty-state">
            Sin accidentes ni vehículos detenidos ahora.
          </div>
        ) : (
          visibleEvents.map((trackedEvent: TrackedEvent) => (
            <EventRow
              key={trackedEvent.identifier}
              trackedEvent={trackedEvent}
              isUnread={props.unreadIdentifiers.has(trackedEvent.identifier)}
              now={props.now}
              onOpen={() => props.onOpenEvent(trackedEvent)}
            />
          ))
        )}
          </>
        )}

        {showsTrafficLights && (
          <section className="panel-section drawer-subsection">
            <div className="eyebrow">Semáforos · hoy y anoche <span className="count">{props.trafficLightReports.length}</span></div>
            {props.trafficLightReports.length === 0 ? (
              <div className="small muted">Sin reportes abiertos.</div>
            ) : (
              props.trafficLightReports.map((report: TrafficLightReport) => (
                <div key={report.key} className="removable-row">
                <button className="event-row" onClick={() => props.onOpenTrafficLight(report)} disabled={!report.place?.coordinates} title={report.place?.coordinates ? "Ver en el mapa" : "Todavía sin ubicar en el mapa"}>
                  <span className="event-badge" style={{ ["--pin-color" as string]: TRAFFIC_LIGHT_COLORS[report.statusKind] }}>
                    <Icon name="traffic-light" size={16} strokeWidth={2} />
                  </span>
                  <div className="grow">
                    <div className="event-title">{report.reason || "Semáforo"} · {report.place?.label || report.locationText || "sin ubicación"}</div>
                    <div className="event-meta">
                      Reportado {formatClockTime(report.reportedAt)} · {formatTimeAgo(report.reportedAt, props.now)}
                    </div>
                    <div className="event-tags">
                      <span className={`tag ${report.statusKind === "new" ? "is-pending" : ""}`}>{report.status || "Sin gestión"}</span>
                      {report.solvedNote && <span className="tag">{report.solvedNote}</span>}
                      {!report.place?.coordinates && <span className="tag">{report.place ? "Sin ubicar" : props.isLookingUpTrafficLightPlaces ? "Buscando ubicación" : "Servicio de direcciones sin respuesta"}</span>}
                      {report.place?.confidence === "doubtful" && <span className="tag">Ubicación dudosa</span>}
                    </div>
                  </div>
                </button>
                <button className="icon-button" onClick={() => props.onMarkTrafficLights([report.key], "hidden")} title="Quitar este aviso (la planilla no cambia)" aria-label="Quitar este aviso">
                  <Icon name="x" size={14} />
                </button>
                </div>
              ))
            )}
            {props.removedTrafficLightKeys.length > 0 && (
              <button className="text-link" onClick={() => props.onMarkTrafficLights(props.removedTrafficLightKeys, "auto")}>
                Mostrar quitados ({props.removedTrafficLightKeys.length})
              </button>
            )}
          </section>
        )}

        {showsSensors && (
          <section className="panel-section drawer-subsection">
            <div className="eyebrow">Sensores Acyclica caídos <span className="count">{props.downSensors.length}</span></div>
            {props.downSensors.length === 0 ? (
              <div className="small muted">Todos los sensores reportan.</div>
            ) : (
              props.downSensors.map((sensor: AcyclicaSensor) => (
                <button key={sensor.identifier} className="event-row" onClick={() => props.onOpenSensor(sensor)} title="Ver en el mapa">
                  <span className="event-badge is-sensor" style={{ ["--pin-color" as string]: SENSOR_COLORS.down }}>
                    <Icon name="wifi-off" size={16} strokeWidth={2} />
                  </span>
                  <div className="grow">
                    <div className="event-title">{sensor.name}</div>
                    <div className="event-meta">
                      {sensor.lastReport ? `Último dato ${formatClockTime(sensor.lastReport)} · ${formatTimeAgo(sensor.lastReport, props.now)}` : "Nunca reportó"}
                    </div>
                    <div className="event-tags">
                      <span className="tag is-not-found">Caído</span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </section>
        )}

        {showsControllers && props.alarmedControllers && (
          <section className="panel-section drawer-subsection">
            <div className="eyebrow">Controladores fuera de On <span className="count">{controllerCount}</span></div>
            {controllerCount === 0 ? (
              <div className="small muted">Todos los controladores en On.</div>
            ) : (
              props.alarmedControllers.map((controller: OmniaController) => (
                <button key={controller.identifier} className="event-row" onClick={() => props.onOpenController(controller)} title="Ver en el mapa">
                  <span className="event-badge is-controller" style={{ ["--pin-color" as string]: controllerStatusColor(controller.status) }}>
                    <Icon name="traffic-light" size={16} strokeWidth={2} />
                  </span>
                  <div className="grow">
                    <div className="event-title">{controller.intersection}</div>
                    <div className="event-meta">
                      Controlador {controller.shortNumber}{controller.alarmSince ? ` · desde ${formatClockTime(controller.alarmSince)} · ${formatTimeAgo(controller.alarmSince, props.now)}` : ""}
                    </div>
                    <div className="event-tags">
                      <span className="tag is-not-found">{controller.status}</span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </section>
        )}

        <section className="panel-section" style={{ borderTop: "1px solid var(--adg-border)", marginTop: 12 }}>
          <div className="eyebrow">Seguir y avisar</div>
          <ToggleRow label="Accidentes" isChecked={settings.watchAccidents} onChange={(isChecked) => updateSettings({ watchAccidents: isChecked })} />
          <ToggleRow label="Vehículos detenidos" isChecked={settings.watchStopped} onChange={(isChecked) => updateSettings({ watchStopped: isChecked })} />
          <ToggleRow label="Sonido" isChecked={settings.playSound} onChange={(isChecked) => updateSettings({ playSound: isChecked })} />
          <ToggleRow
            label="Aviso del navegador"
            isChecked={settings.browserNotifications}
            onChange={(isChecked) => (isChecked ? props.onEnableBrowserNotifications() : updateSettings({ browserNotifications: false }))}
          />
        </section>
      </div>
    </aside>
  );
}

interface EventRowProps {
  trackedEvent: TrackedEvent;
  isUnread: boolean;
  now: number;
  onOpen: () => void;
}

// One event in the list: badge with the same ring as the map pin, title, times and status tags.
function EventRow({ trackedEvent, isUnread, now, onOpen }: EventRowProps): ReactElement {
  const review = trackedEvent.review;
  // Same ring as the map pin: the review decision wins, then light blue once someone opened the event.
  const viewers: EventViewer[] = trackedEvent.viewers ?? [];
  const ringClass: string =
    review?.status === "confirmed" ? "is-confirmed" : review?.status === "not_found" ? "is-not-found" : viewers.length > 0 ? "is-viewed" : "";
  return (
    <button className={`event-row ${isUnread ? "is-unread" : ""} ${trackedEvent.isActive ? "" : "is-ended"}`} onClick={onOpen}>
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
          {trackedEvent.isActive ? (
            <span className="tag is-active">Activo</span>
          ) : (
            <span className="tag">Terminó {formatTimeAgo(trackedEvent.endedAt ?? trackedEvent.lastSeenAt, now)}</span>
          )}
          {review ? (
            <span className={`tag ${review.status === "confirmed" ? "is-confirmed" : "is-not-found"}`}>
              <Icon name={review.status === "confirmed" ? "eye" : "eye-off"} size={12} />
              {review.status === "confirmed" ? "Visto" : "No ubicable"} · {review.reviewerName} · {formatClockTime(review.reviewedAt)}
            </span>
          ) : (
            <span className="tag is-pending">Pendiente</span>
          )}
          {!review && viewers.length > 0 && (
            <span className="tag is-viewed">
              <Icon name="eye" size={12} />
              Abierto · {viewers.map((viewer: EventViewer) => viewer.userName).join(", ")}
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
  isChecked: boolean;
  onChange: (isChecked: boolean) => void;
}

// A labelled on/off switch, also used by the sidebar.
export function ToggleRow({ label, meta, isChecked, onChange }: ToggleRowProps): ReactElement {
  return (
    <label className="toggle-row">
      <span className="grow">{label}</span>
      {meta && <span className="meta">{meta}</span>}
      <span className="switch">
        <input type="checkbox" checked={isChecked} onChange={(changeEvent) => onChange(changeEvent.target.checked)} />
        <span />
      </span>
    </label>
  );
}
