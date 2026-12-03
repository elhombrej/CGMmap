// Left sidebar: layer switches, base map, and the tiles that open the right drawers (travel times and
// "vía pública"). Turning on the "Vía pública" switch also opens its drawer, where its options live. Search and
// the operator's name live in the top bar (src/components/TopBar.tsx). Config cards from the old page (Waze sources, refresh intervals,
// manual My Maps refresh) are gone: the server polls Waze for everyone, and My Maps loads on open.
// src/App.tsx renders this component and owns all the state it displays.

import type { ReactElement } from "react";
import type { UpdateSettings, UserSettings } from "../settings";
import type { BusSessionState } from "../buses/useBusSession";
import { BASE_MAPS, DEFAULT_BASE_MAP } from "../map/mapLayers";
import { Icon } from "../icons";
import { ToggleRow } from "./AlertsDrawer";

export interface LoadStatus {
  message: string;
  isError: boolean;
}

interface SidebarProps {
  isOpen: boolean;
  settings: UserSettings;
  updateSettings: UpdateSettings;
  cameraCount: number;
  wazeAlertCount: number;
  cameraStatus: LoadStatus;
  wazeStatus: LoadStatus;
  busSession: BusSessionState;
  isTravelTimesOpen: boolean;
  onToggleTravelTimes: () => void;
  viaPublicaCount: number;
  isViaPublicaOpen: boolean;
  onSetViaPublicaLayer: (isChecked: boolean) => void;
  onToggleViaPublica: () => void;
  onFitMap: () => void;
  onClose: () => void;
}

function statusClass(status: LoadStatus): string {
  if (status.isError) return "is-error";
  return status.message && !status.message.startsWith("Cargando") ? "is-ok" : "";
}

export function Sidebar(props: SidebarProps): ReactElement {
  const { settings, updateSettings, busSession } = props;
  return (
    <aside className={`side-panel left ${props.isOpen ? "" : "is-hidden"}`} aria-label="Panel de capas" aria-hidden={!props.isOpen}>
      <header className="panel-header">
        <div className="grow">
          <div className="eyebrow">01 / Centro de monitoreo</div>
          <h1 className="split-title">
            Mapa CGM. <em>Cámaras y Waze.</em>
          </h1>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Ocultar panel" aria-label="Ocultar panel" style={{ color: "inherit" }}>
          <Icon name="chevron-left" size={20} />
        </button>
      </header>

      <div className="panel-scroll">
        <section className="panel-section">
          <div className="eyebrow">Capas</div>
          <ToggleRow label="Cámaras" meta={String(props.cameraCount || "")} isChecked={settings.showCameras} onChange={(isChecked) => updateSettings({ showCameras: isChecked })} />
          <ToggleRow label="Waze" meta={String(props.wazeAlertCount || "")} isChecked={settings.showWaze} onChange={(isChecked) => updateSettings({ showWaze: isChecked })} />
          <ToggleRow
            label="Buses con cámara"
            meta={busSession.secondsLeft && busSession.showCameraBuses ? `${busSession.cameraCount} · ${busSession.secondsLeft} s` : ""}
            isChecked={busSession.showCameraBuses}
            onChange={busSession.setShowCameraBuses}
          />
          <ToggleRow
            label="Todos los buses"
            meta={busSession.secondsLeft && busSession.showAllBuses ? `${busSession.allCount} · ${busSession.secondsLeft} s` : ""}
            isChecked={busSession.showAllBuses}
            onChange={busSession.setShowAllBuses}
          />
          <ToggleRow
            label="Vía pública"
            meta={settings.showViaPublica && props.viaPublicaCount ? String(props.viaPublicaCount) : ""}
            isChecked={settings.showViaPublica}
            onChange={props.onSetViaPublicaLayer}
          />
          {busSession.statusMessage && <div className={`status-line ${busSession.isError ? "is-error" : ""}`}>{busSession.statusMessage}</div>}
          <div className={`status-line ${statusClass(props.wazeStatus)}`}>Waze: {props.wazeStatus.message}</div>
          <div className={`status-line ${statusClass(props.cameraStatus)}`}>My Maps: {props.cameraStatus.message}</div>
        </section>

        <section className="panel-section">
          <div className="eyebrow">Herramientas</div>
          <button className={`launch-tile ${props.isTravelTimesOpen ? "is-active" : ""}`} onClick={props.onToggleTravelTimes} aria-expanded={props.isTravelTimesOpen}>
            <Icon name="clock" size={20} />
            <span className="grow">
              <span className="tile-number">02</span>
              <span className="tile-title" style={{ display: "block" }}>Tiempos de viaje</span>
              <span className="small muted">Turno tarde 15:45 a 20:30</span>
            </span>
            <span aria-hidden="true">{props.isTravelTimesOpen ? "←" : "→"}</span>
          </button>
          <button className={`launch-tile ${props.isViaPublicaOpen ? "is-active" : ""}`} onClick={props.onToggleViaPublica} aria-expanded={props.isViaPublicaOpen} style={{ marginTop: 8 }}>
            <Icon name="construction" size={20} />
            <span className="grow">
              <span className="tile-number">03</span>
              <span className="tile-title" style={{ display: "block" }}>Actividad en vía pública</span>
              <span className="small muted">Cortes, obras y reservas de la Intendencia</span>
            </span>
            <span aria-hidden="true">{props.isViaPublicaOpen ? "←" : "→"}</span>
          </button>
        </section>

        <section className="panel-section">
          <div className="eyebrow">Vista</div>
          <ToggleRow label="Modo oscuro" isChecked={settings.isDarkMode} onChange={(isChecked) => updateSettings({ isDarkMode: isChecked })} />
          <label className="field-label" htmlFor="base-map-select" style={{ marginTop: 12 }}>Mapa base</label>
          <select id="base-map-select" className="select-input" value={BASE_MAPS[settings.baseMapName] ? settings.baseMapName : DEFAULT_BASE_MAP} onChange={(changeEvent) => updateSettings({ baseMapName: changeEvent.target.value })}>
            {Object.keys(BASE_MAPS).map((baseMapName: string) => (
              <option key={baseMapName} value={baseMapName}>{baseMapName}</option>
            ))}
          </select>
          <div className="button-row" style={{ marginTop: 16 }}>
            <button className="button" onClick={props.onFitMap}>
              <Icon name="maximize" size={14} /> Ajustar
            </button>
          </div>
        </section>
      </div>
    </aside>
  );
}
