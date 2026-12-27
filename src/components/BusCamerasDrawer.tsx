// The bus cameras drawer, opened from the bus button in the top bar (src/components/TopBar.tsx) or by clicking a
// camera bus on the map. It asks for the platform's user first, then shows the open cameras on top
// (src/components/BusCameraVideo.tsx) and the list of buses below. The data comes from src/busCameras/useBusCameras.ts
// and src/App.tsx owns which cameras are open, because the map opens them too.

import { useState, type FormEvent, type ReactElement } from "react";
import { BUS_CAMERA_WEB_URL } from "../busCameras/busCameraApi";
import type { BusCameras, CameraBusStatus } from "../busCameras/useBusCameras";
import { Icon } from "../icons";
import { BusCameraVideo } from "./BusCameraVideo";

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
  showOnMap: boolean;
  onChangeShowOnMap: (isOn: boolean) => void;
  onClose: () => void;
}

export function BusCamerasDrawer(props: BusCamerasDrawerProps): ReactElement {
  const { busCameras } = props;
  const connectedCount: number = busCameras.buses.filter((bus: CameraBusStatus) => bus.isConnected).length;
  return (
    <aside className={`side-panel right ${props.isOpen ? "" : "is-hidden"}`} aria-label="Cámaras de buses" aria-hidden={!props.isOpen}>
      <header className="panel-header">
        <div className="grow">
          <h2 className="split-title">Cámaras de buses</h2>
          <div className="online-strip">{busCameras.hasLoaded ? `${connectedCount} conectados de ${busCameras.buses.length}` : "En vivo desde los buses"}</div>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Cerrar" aria-label="Cerrar cámaras de buses" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>
      {busCameras.sessionKey ? <CameraBrowser {...props} sessionKey={busCameras.sessionKey} /> : <SignInForm busCameras={busCameras} />}
    </aside>
  );
}

// Asks for the platform's own user and password. The password goes straight to the platform and is not kept.
function SignInForm({ busCameras }: { busCameras: BusCameras }): ReactElement {
  const [userName, setUserName] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [isSending, setIsSending] = useState<boolean>(false);
  const [failureMessage, setFailureMessage] = useState<string>("");

  const submit = async (formEvent: FormEvent): Promise<void> => {
    formEvent.preventDefault();
    setIsSending(true);
    setFailureMessage("");
    try {
      await busCameras.signIn(userName.trim(), password);
    } catch (error) {
      setFailureMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setPassword("");
      setIsSending(false);
    }
  };

  const message: string = failureMessage || busCameras.errorMessage;
  return (
    <form className="panel-scroll bus-camera-sign-in" onSubmit={(formEvent: FormEvent) => void submit(formEvent)}>
      <p>Ingresá con tu usuario de OTTO. Si el navegador pide acceso a la red local, elegí Permitir.</p>
      <label>
        <span className="field-label">Usuario</span>
        <input className="text-input" name="bus-camera-user" value={userName} onChange={(changeEvent) => setUserName(changeEvent.target.value)} autoComplete="off" required />
      </label>
      <label>
        <span className="field-label">Contraseña</span>
        <input className="text-input" name="bus-camera-password" type="password" value={password} onChange={(changeEvent) => setPassword(changeEvent.target.value)} autoComplete="off" required />
      </label>
      <button className="button primary full" type="submit" disabled={isSending}>{isSending ? "Ingresando…" : "Ingresar"}</button>
      {message && <div className="status-line is-error" role="alert">{message}</div>}
      <a className="text-link" href={BUS_CAMERA_WEB_URL} target="_blank" rel="noreferrer">Abrir la página de OTTO</a>
    </form>
  );
}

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
        <div className={`bus-video-grid ${openBuses.length > 1 ? "is-split" : ""}`}>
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
          <button key={bus.identifier} className={`event-row ${openIdentifiers.includes(bus.identifier) ? "is-last-opened" : ""}`} disabled={!bus.isConnected} onClick={() => props.onOpenCamera(bus.identifier)} title={bus.isConnected ? "Ver la cámara" : "Sin conexión"}>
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
