// The bar across the top of the app, in the style of the SharePoint suite bar: the panel toggle and the
// app name and its version, with the button that opens the changes of each one, on the left, the one search box in the middle (src/components/GlobalSearch.tsx), and the
// Omnia button, the bus cameras button, the alerts bell and the operator's name on the right. src/App.tsx renders it above the map and owns the
// state it shows; the sidebar and the alerts drawer open and close from here.

import type { ReactElement } from "react";
import type { TrackedEvent } from "../../shared/types";
import type { CameraFeature } from "../map/parseKml";
import type { ResolvedPlace } from "../geocoding/ideUruguay";
import { GlobalSearch, type SearchServiceItem } from "./GlobalSearch";
import { Icon } from "../icons";

interface TopBarProps {
  cameras: CameraFeature[];
  trackedEvents: TrackedEvent[];
  onOpenEvent: (eventIdentifier: string) => void;
  // Everything else to search (Omnia, Acyclica, semáforos, vía pública, Waze), built in App.tsx.
  serviceItems: SearchServiceItem[];
  onOpenServiceItem: (item: SearchServiceItem) => void;
  onPickCamera: (camera: CameraFeature) => void;
  onPickPlace: (place: ResolvedPlace) => void;
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
  isAlertsDrawerOpen: boolean;
  unreadCount: number;
  onToggleAlerts: () => void;
  // Omnia controllers out of "On" right now; null until Omnia was read (the button is hidden then).
  omniaAlarmCount: number | null;
  // The Omnia drawer is its own panel, open or closed independently of the notification drawer.
  isOmniaDrawerOpen: boolean;
  onToggleOmnia: () => void;
  userName: string;
  onEditName: () => void;
  // Opens the changes of each version (VersionChangesDialog.tsx).
  onOpenVersionChanges: () => void;
}

export function TopBar(props: TopBarProps): ReactElement {
  return (
    <header className="top-bar">
      <div className="top-bar-start">
        <button
          className={`top-bar-button ${props.isSidebarOpen ? "is-active" : ""}`}
          onClick={props.onToggleSidebar}
          title={props.isSidebarOpen ? "Ocultar panel" : "Mostrar panel"}
          aria-label={props.isSidebarOpen ? "Ocultar panel" : "Mostrar panel"}
          aria-pressed={props.isSidebarOpen}
        >
          <Icon name="layers" size={18} />
        </button>
        <span className="top-bar-title">
          Mapa CGM<span className="top-bar-title-light"> · v{__APP_VERSION__}</span>
          {/* The dev site (https://elhombrej.github.io/CGMmap/dev/, built from the "dev" branch) says so, so nobody works on it by mistake. */}
          {import.meta.env.VITE_SITE_LABEL && <span className="top-bar-site-label">{import.meta.env.VITE_SITE_LABEL}</span>}
          {__IS_ADMIN_SITE__ && <span className="top-bar-site-label is-admin">ADMIN</span>}
        </span>
        <button type="button" className="top-bar-version-changes" onClick={props.onOpenVersionChanges} title="Ver los cambios de cada versión" aria-label="Ver los cambios de cada versión">
          <Icon name="info" size={16} />
        </button>
      </div>

      <GlobalSearch
        cameras={props.cameras}
        trackedEvents={props.trackedEvents}
        serviceItems={props.serviceItems}
        onOpenServiceItem={props.onOpenServiceItem}
        onPickCamera={props.onPickCamera}
        onPickPlace={props.onPickPlace}
        onOpenEvent={props.onOpenEvent}
      />

      <div className="top-bar-end">
        {props.omniaAlarmCount !== null && (
          <button className={`top-bar-button ${props.isOmniaDrawerOpen ? "is-active" : ""}`} onClick={props.onToggleOmnia} aria-pressed={props.isOmniaDrawerOpen} title="Controladores Omnia" aria-label={`Controladores Omnia, ${props.omniaAlarmCount} fuera de On`}>
            <Icon name="traffic-light" size={18} />
            {props.omniaAlarmCount > 0 && <span className="badge-count">{props.omniaAlarmCount}</span>}
          </button>
        )}
        <button
          className={`top-bar-button ${props.isAlertsDrawerOpen ? "is-active" : ""}`}
          onClick={props.onToggleAlerts}
          title="Alertas"
          aria-label={`Alertas, ${props.unreadCount} sin leer`}
          aria-pressed={props.isAlertsDrawerOpen}
        >
          <Icon name="bell" size={18} />
          {props.unreadCount > 0 && <span className="badge-count">{props.unreadCount}</span>}
        </button>
        <button className="top-bar-user" onClick={props.onEditName} title="Cambiar nombre">
          <Icon name="user" size={16} />
          <span className="top-bar-user-name">{props.userName || "Ingresar nombre"}</span>
        </button>
      </div>
    </header>
  );
}
