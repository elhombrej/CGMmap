// The Omnia drawer: the traffic-light controllers that are not "On" right now, newest first. It is opened from the
// Omnia button in the top bar (src/components/TopBar.tsx) and is a panel of its own, so it can stay open next to the
// notification drawer (src/components/AlertsDrawer.tsx, whose "Omnia" tab lists the same controllers) or any other
// right drawer; it sits to the left of that one (see "omnia-panel" in src/styles/theme.css). Clicking a row frames
// the controller on the map and opens its popup.

import type { ReactElement } from "react";
import type { LatitudeLongitude } from "../../shared/types";
import type { OmniaController } from "../controllers/useControllerStatus";
import type { MapSelection } from "../map/MapView";
import type { TrafficLightSources } from "../trafficLights/incidentSources";
import { Icon } from "../icons";
import { ControllerRow } from "./AlertsDrawer";

interface OmniaDrawerProps {
  isOpen: boolean;
  // Controllers not "On" right now, already sorted (App.tsx).
  controllers: OmniaController[];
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
