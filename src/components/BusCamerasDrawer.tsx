// The bus cameras drawer, opened from the bus button in the top bar (src/components/TopBar.tsx) or by clicking a
// camera bus on the map. It asks for the platform's user first, then shows the open cameras on top
// (src/components/BusCameraVideo.tsx) and the list of buses below. The data comes from src/busCameras/useBusCameras.ts
// and src/App.tsx owns which cameras are open, because the map opens them too.

import { memo, useState, type ReactElement } from "react";
import type { BusCameras, CameraBusStatus } from "../busCameras/useBusCameras";
import { Icon } from "../icons";
import { BusCameraSignIn } from "./BusCameraSignIn";
import { BusCameraVideo } from "./BusCameraVideo";
import { DrawerResizeHandle } from "./DrawerResizeHandle";

interface BusCamerasDrawerProps {
  isOpen: boolean;
  busCameras: BusCameras;
  // The buses whose camera is open, oldest first.
  openIdentifiers: string[];
  onOpenCamera: (identifier: string) => void;
  onCloseCamera: (identifier: string) => void;
  onLocate: (coordinates: [number, number]) => void;
  // The line and destination of a bus from the city's feed ("125 → Playa del Cerro"), or "" when unknown.
  describeRoute: (label: string) => string;
  width: number;
  onChangeWidth: (width: number) => void;
  showOnMap: boolean;
  onChangeShowOnMap: (isOn: boolean) => void;
  onClose: () => void;
}

// Memoized: the list is long and the map page renders often, so App.tsx passes stable callbacks.
export const BusCamerasDrawer = memo(function BusCamerasDrawer(props: BusCamerasDrawerProps): ReactElement {
  const { busCameras } = props;
  const connectedCount: number = busCameras.buses.filter((bus: CameraBusStatus) => bus.isConnected).length;
  return (
    <aside className={`side-panel right bus-cameras-panel ${props.isOpen ? "" : "is-hidden"}`} aria-label="Cámaras de buses" aria-hidden={!props.isOpen}>
      <DrawerResizeHandle width={props.width} widthVariable="--bus-drawer-width" onChangeWidth={props.onChangeWidth} />
      <header className="panel-header">
        <div className="grow">
          <h2 className="split-title">Cámaras de buses</h2>
          <div className="online-strip">{busCameras.hasLoaded ? `${connectedCount} conectados de ${busCameras.buses.length}` : "En vivo desde los buses"}</div>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Cerrar" aria-label="Cerrar cámaras de buses" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>
      {busCameras.sessionKey ? <CameraBrowser {...props} sessionKey={busCameras.sessionKey} /> : <div className="panel-scroll"><BusCameraSignIn busCameras={busCameras} onSignedIn={() => props.onChangeShowOnMap(true)} /></div>}
    </aside>
  );
});

// The signed-in view: open cameras, search, and the list of buses.
function CameraBrowser(props: BusCamerasDrawerProps & { sessionKey: string }): ReactElement {
  const { busCameras, openIdentifiers } = props;
  const [searchText, setSearchText] = useState<string>("");
  const [showDisconnected, setShowDisconnected] = useState<boolean>(false);

  const describedBuses: Array<{ bus: CameraBusStatus; route: string }> = busCameras.buses.map((bus: CameraBusStatus) => ({ bus, route: props.describeRoute(bus.label) }));
  const searchWords: string[] = searchText.toLowerCase().split(/\s+/).filter(Boolean);
  const visibleBuses = describedBuses.filter(
    ({ bus, route }) => (bus.isConnected || showDisconnected) && searchWords.every((word: string) => `${bus.label} ${route}`.toLowerCase().includes(word)),
  );
  // Closing the drawer removes the videos, so no bus keeps sending while nobody looks.
  const openBuses: CameraBusStatus[] = props.isOpen
    ? openIdentifiers.flatMap((identifier: string) => busCameras.buses.find((bus: CameraBusStatus) => bus.identifier === identifier) ?? [])
    : [];

  return (
    <>
      {openBuses.length > 0 && (
        <div className="bus-video-grid">
          {openBuses.map((bus: CameraBusStatus) => {
            const coordinates: [number, number] | null = bus.coordinates;
            return (
              <BusCameraVideo
                key={bus.identifier}
                sessionKey={props.sessionKey}
                busIdentifier={bus.identifier}
                title={bus.label}
                channelCount={bus.channelCount}
                onLocate={coordinates ? () => props.onLocate(coordinates) : null}
                onClose={() => props.onCloseCamera(bus.identifier)}
              />
            );
          })}
        </div>
      )}
      <div className="bus-camera-filters">
        <div className="search-field">
          <Icon name="search" size={16} />
          <input className="text-input" type="search" value={searchText} onChange={(changeEvent) => setSearchText(changeEvent.target.value)} placeholder="Coche, empresa o línea" aria-label="Buscar bus con cámara" />
        </div>
        <CheckRow label="Mostrar en el mapa" isChecked={props.showOnMap} onChange={props.onChangeShowOnMap} />
        <CheckRow label="Incluir desconectados" isChecked={showDisconnected} onChange={setShowDisconnected} />
        {busCameras.errorMessage && <div className="status-line is-error" role="alert">{busCameras.errorMessage}</div>}
      </div>
      <div className="panel-scroll">
        {visibleBuses.length === 0 && (
          <div className="small muted drawer-empty">
            {busCameras.hasLoaded ? "Ningún bus coincide." : busCameras.errorMessage ? "Sin datos todavía." : "Cargando buses…"}
          </div>
        )}
        {visibleBuses.map(({ bus, route }) => (
          <button key={bus.identifier} className={`event-row bus-camera-row ${openIdentifiers.includes(bus.identifier) ? "is-last-opened" : ""}`} disabled={!bus.isConnected} onClick={() => props.onOpenCamera(bus.identifier)} title={bus.isConnected ? "Ver la cámara" : "Sin conexión"}>
            <span className="event-badge" style={{ ["--pin-color" as string]: bus.isConnected ? "#7c3aed" : "#8b98a8" }}>
              <Icon name={bus.isConnected ? "bus" : "video-off"} size={16} strokeWidth={2} />
            </span>
            <div className="grow">
              <div className="event-title">{bus.label}</div>
              <div className="event-meta">{[route, bus.isConnected ? (bus.coordinates ? "" : "sin posición") : "sin conexión"].filter(Boolean).join(" · ") || "Conectado"}</div>
            </div>
          </button>
        ))}
        <div className="bus-camera-footer">
          <button className="text-link" onClick={busCameras.signOut}>Salir de cámaras de buses</button>
        </div>
      </div>
    </>
  );
}

function CheckRow({ label, isChecked, onChange }: { label: string; isChecked: boolean; onChange: (isOn: boolean) => void }): ReactElement {
  return (
    <label className="toggle-row">
      <span className="grow">{label}</span>
      <span className="switch">
        <input type="checkbox" checked={isChecked} onChange={(changeEvent) => onChange(changeEvent.target.checked)} />
        <span />
      </span>
    </label>
  );
}
