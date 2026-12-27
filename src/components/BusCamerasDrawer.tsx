// The bus cameras drawer. The "Buses OTTO" switch of src/components/Sidebar.tsx opens it, and so does a click on a
// camera bus of the map. On top it lists the buses on their way to the selected incident: a click goes to the bus on
// the map. Below are the open cameras (src/components/BusCameraVideo.tsx), at most two per row. The data comes from src/busCameras/useBusCameras.ts and src/App.tsx owns which cameras are
// open, because the map opens them.

import { memo, type ReactElement } from "react";
import type { CameraBus } from "../busCameras/busCameraApi";
import type { ApproachingBus, BusCameras, CameraBusStatus } from "../busCameras/useBusCameras";
import { Icon } from "../icons";
import { BusCameraVideo } from "./BusCameraVideo";
import { DrawerResizeHandle } from "./DrawerResizeHandle";

interface BusCamerasDrawerProps {
  isOpen: boolean;
  busCameras: BusCameras;
  // The buses whose camera is in the drawer, newest first.
  openCameras: CameraBus[];
  // The bus marked on the map; its camera is marked too.
  chosenIdentifier: string | null;
  // How many times each one was asked to play; one that was never asked stays stopped.
  playRequests: Record<string, number>;
  // "Mantener los videos abiertos", in the sidebar.
  keepsVideosOpen: boolean;
  onCloseCamera: (identifier: string) => void;
  onLocate: (identifier: string, coordinates: [number, number]) => void;
  width: number;
  onChangeWidth: (width: number) => void;
  onClose: () => void;
}

// Memoized: the map page renders often and the videos should not, so App.tsx passes stable callbacks.
export const BusCamerasDrawer = memo(function BusCamerasDrawer(props: BusCamerasDrawerProps): ReactElement {
  const { busCameras } = props;
  const { sessionKey } = busCameras;
  // Closing the drawer removes the videos, so no bus keeps sending while nobody looks.
  const openCameras: CameraBus[] = props.isOpen ? props.openCameras : [];
  return (
    <aside className={`side-panel right bus-cameras-panel ${props.isOpen ? "" : "is-hidden"}`} aria-label="Cámaras de buses" aria-hidden={!props.isOpen}>
      <DrawerResizeHandle width={props.width} widthVariable="--bus-drawer-width" onChangeWidth={props.onChangeWidth} />
      <header className="panel-header">
        <div className="grow">
          <h2 className="split-title">Cámaras de buses</h2>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Cerrar" aria-label="Cerrar cámaras de buses" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>
      <div className="panel-scroll">
        {busCameras.errorMessage && <div className="status-line is-error" role="alert">{busCameras.errorMessage}</div>}
        {/* In the place of the list when there is none; src/App.tsx says the same in the detail drawer. */}
        {busCameras.hasNoApproachingBuses && <div className={`status-line approaching-none ${busCameras.approachingSummary.isError ? "is-error" : ""}`} role="status">{busCameras.approachingSummary.message}</div>}
        {busCameras.approachingBuses.length > 0 && (
          <section className="approaching-buses" aria-label="Buses que van al incidente">
            <h3 className="approaching-buses-title">Van al incidente · {busCameras.approachingBuses.length}</h3>
            {busCameras.approachingBuses.map((bus: ApproachingBus) => (
              <button
                key={bus.identifier}
                type="button"
                className={`approaching-bus ${bus.identifier === props.chosenIdentifier ? "is-chosen" : ""}`}
                onClick={() => props.onLocate(bus.identifier, bus.coordinates)}
                title="Ver el bus en el mapa"
              >
                <Icon name="bus" size={15} />
                <span className="grow"><strong>{bus.label}</strong> {bus.route}</span>
                <span className="approaching-bus-distance">{bus.distance}</span>
              </button>
            ))}
          </section>
        )}
        {sessionKey && openCameras.length > 0 ? (
          <div className="bus-video-grid">
            {openCameras.map((bus: CameraBus) => {
              // Without refreshes the last position may be old, so it is not offered.
              const coordinates: [number, number] | null = busCameras.isWatching
                ? (busCameras.buses.find((candidate: CameraBusStatus) => candidate.identifier === bus.identifier)?.coordinates ?? null)
                : null;
              return (
                <BusCameraVideo
                  key={bus.identifier}
                  sessionKey={sessionKey}
                  busIdentifier={bus.identifier}
                  title={bus.label}
                  isNearPoint={busCameras.approachingBuses.some((approachingBus: ApproachingBus) => approachingBus.identifier === bus.identifier && approachingBus.isNear)}
                  isChosen={bus.identifier === props.chosenIdentifier}
                  channelCount={bus.channelCount}
                  playRequest={props.playRequests[bus.identifier] ?? 0}
                  keepsOpen={props.keepsVideosOpen}
                  onLocate={coordinates ? () => props.onLocate(bus.identifier, coordinates) : null}
                  onClose={() => props.onCloseCamera(bus.identifier)}
                />
              );
            })}
          </div>
        ) : (
          <div className="small muted drawer-empty">
            {busCameras.approachingBuses.length > 0
              ? "Tocá un bus de la lista para ir a él y después tocalo en el mapa para ver su cámara."
              : busCameras.hasNoApproachingBuses ? "Tocá un bus en el mapa para ver su cámara acá." : sessionKey ? "Elegí un incidente en el mapa para ver los buses que van hacia él, o prendé \"Mostrar todos en el mapa\". Tocá un bus para ver su cámara acá." : "Ingresá con tu usuario en Buses OTTO, en el panel izquierdo."}
          </div>
        )}
      </div>
    </aside>
  );
});
