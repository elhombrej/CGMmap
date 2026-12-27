// The Omnia drawer: the traffic-light controllers that are not "On" right now, newest first. It is opened from the
// Omnia button in the top bar (src/components/TopBar.tsx) and is a panel of its own, so it can stay open next to the
// notification drawer (src/components/AlertsDrawer.tsx, whose "Recientes" lists the same controllers until cleared) or any other
// right drawer; it sits to the left of that one (see "omnia-panel" in src/styles/theme.css). Clicking a row frames
// the controller on the map and opens its popup.

import type { ReactElement } from "react";
import type { ControllerMark, LatitudeLongitude } from "../../shared/types";
import type { OmniaController } from "../controllers/useControllerStatus";
import type { MapSelection } from "../map/MapView";
import type { TrafficLightSources } from "../trafficLights/incidentSources";
import { Icon } from "../icons";
import { controllerStatusColor } from "../map/mapLayers";
import { firstNameOf, formatClockTime, formatTimeAgo } from "../format";
import { SourceTags } from "./AlertsDrawer";


interface OmniaDrawerProps {
  isOpen: boolean;
  // Controllers not "On" right now, already sorted (App.tsx).
  controllers: OmniaController[];
  // Shared "Encendido" / "Apagado" marks by controller id (useSharedState).
  controllerMarks: Record<string, ControllerMark> | null;
  now: number;
  // What was opened last anywhere in the app; its row is highlighted.
  lastOpened: MapSelection | null;
  trafficLightSourcesAt: (coordinates: LatitudeLongitude) => TrafficLightSources;
  onOpenController: (controller: OmniaController) => void;
  onClose: () => void;
}

export function OmniaDrawer(props: OmniaDrawerProps): ReactElement {
  return (
    <aside className={`side-panel right omnia-panel ${props.isOpen ? "" : "is-hidden"}`} aria-label="Controladores Omnia" aria-hidden={!props.isOpen}>
      <header className="panel-header">
        <div className="grow">
          <h2 className="split-title">Omnia</h2>
          <div className="online-strip">Controladores fuera de On · {props.controllers.length}</div>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Cerrar" aria-label="Cerrar Omnia" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>
      <div className="panel-scroll">
        {props.controllers.length === 0 ? (
          <div className="small muted drawer-empty">Todos los controladores en On.</div>
        ) : (
          props.controllers.map((controller: OmniaController) => (
            <ControllerRow
              key={controller.identifier}
              controller={controller}
              mark={props.controllerMarks?.[controller.identifier]}
              isNew={false}
              sources={props.trafficLightSourcesAt(controller.coordinates)}
              isLastOpened={props.lastOpened?.kind === "controller" && props.lastOpened.identifier === controller.identifier}
              now={props.now}
              onOpen={() => props.onOpenController(controller)}
            />
          ))
        )}
      </div>
    </aside>
  );
}

// One controller: badge in the status colour, intersection, since when, status tag, the operators' mark
// (or "Abierto" when someone only opened it) and the tags of the other sources.
interface ControllerRowProps {
  controller: OmniaController;
  mark: ControllerMark | undefined;
  isNew: boolean;
  sources: TrafficLightSources | null;
  isLastOpened: boolean;
  now: number;
  onOpen: () => void;
}

export function ControllerRow({ controller, mark, isNew, sources, isLastOpened, now, onOpen }: ControllerRowProps): ReactElement {
  return (
    <button className={`event-row ${isNew ? "is-unread" : ""} ${isLastOpened ? "is-last-opened" : ""}`} onClick={onOpen} title="Ver en el mapa">
      <span className="event-badge is-controller" style={{ ["--pin-color" as string]: controllerStatusColor(controller.status) }}>
        <Icon name="traffic-light" size={16} strokeWidth={2} />
      </span>
      <div className="grow">
        <div className="event-title">{controller.intersection}</div>
        <div className="event-meta">
          Controlador {controller.codeNumber}
          {controller.alarmSince
            ? ` · desde ${formatClockTime(controller.alarmSince)} · ${formatTimeAgo(controller.alarmSince, now)}`
            : controller.lastReportedAt
              ? ` · último reporte ${formatClockTime(controller.lastReportedAt)} · ${formatTimeAgo(controller.lastReportedAt, now)}`
              : ""}
        </div>
        <div className="event-tags">
          <span className="tag is-not-found">{controller.status}</span>
          {mark?.status ? (
            <span className={`tag ${mark.status === "on" ? "is-confirmed" : "is-not-found"}`}>
              <Icon name={mark.status === "on" ? "power" : "power-off"} size={12} />
              {mark.status === "on" ? "Encendido" : "Apagado"} · {firstNameOf(mark.userName)} · {formatTimeAgo(mark.markedAt, now)}
            </span>
          ) : (
            mark && mark.viewers.length > 0 && (
              <span className="tag is-viewed">
                <Icon name="eye" size={12} />
                Abierto · {mark.viewers.map((viewer) => firstNameOf(viewer.userName)).join(", ")}
              </span>
            )
          )}
          <SourceTags sources={sources} current="controller" />
        </div>
      </div>
    </button>
  );
}

