// The bus cameras drawer. The "Buses OTTO" switch of src/components/Sidebar.tsx opens it, and so does a click on a
// camera bus of the map. It has
// the open cameras (src/components/BusCameraVideo.tsx), one or two per row, as the operator chooses. The data comes from
// src/busCameras/useBusCameras.ts and src/App.tsx owns which cameras are open, because the map opens them.

import { memo, type ReactElement } from "react";
import type L from "leaflet";
import type { CameraBus } from "../busCameras/busCameraApi";
import type { ApproachingBus, BusCameras, CameraBusStatus } from "../busCameras/useBusCameras";
import { Icon } from "../icons";
import { ApproachingBusList } from "./ApproachingBusList";
import { BusCameraVideo } from "./BusCameraVideo";
import { DrawerResizeHandle } from "./DrawerResizeHandle";

interface BusCamerasDrawerProps {
  isOpen: boolean;
  busCameras: BusCameras;
  // The buses whose camera is in the drawer, newest first.
  openCameras: CameraBus[];
  // The bus marked on the map; its camera is marked too.
  chosenIdentifier: string | null;
  // Whether the buses on their way to the incident are listed here, because there is no detail drawer to list them.
  showsApproachingBuses: boolean;
  // How many times each one was clicked on the map; every click tries a cut video again.
  playRequests: Record<string, number>;
  onCloseCamera: (identifier: string) => void;
  onLocate: (identifier: string, coordinates: [number, number]) => void;
  camerasPerRow: 1 | 2;
  onChangeCamerasPerRow: (camerasPerRow: 1 | 2) => void;
  width: number;
  onChangeWidth: (width: number) => void;
  onClose: () => void;
  // The buses about to reach an accident or stopped vehicle, whether or not it is the selected one, and the ones a little
  // before that.
  nearIncidentIdentifiers: string[];
  arrivingIdentifiers: string[];
  // Where a recording shows its bus.
  map: L.Map | null;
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
      <div className="mode-switch bus-camera-layout" role="radiogroup" aria-label="Cámaras por fila">
        {([1, 2] as const).map((camerasPerRow: 1 | 2) => (
          <button
            key={camerasPerRow}
            type="button"
            role="radio"
            aria-checked={props.camerasPerRow === camerasPerRow}
            className={`mode-switch-option ${props.camerasPerRow === camerasPerRow ? "is-selected" : ""}`}
            onClick={() => props.onChangeCamerasPerRow(camerasPerRow)}
          >
            {camerasPerRow === 1 ? "1 por fila" : "2 por fila"}
          </button>
        ))}
      </div>
      <div className="panel-scroll">
        {busCameras.errorMessage && <div className="status-line is-error" role="alert">{busCameras.errorMessage}</div>}
        {busCameras.routeProblem && <div className="status-line approaching-none" role="status">{busCameras.routeProblem}</div>}
        {props.showsApproachingBuses && <ApproachingBusList busCameras={busCameras} chosenIdentifier={props.chosenIdentifier} onLocate={props.onLocate} />}
        {sessionKey && openCameras.length > 0 ? (
          <div className="bus-video-grid" style={{ gridTemplateColumns: `repeat(${props.camerasPerRow}, minmax(0, 1fr))` }}>
            {openCameras.map((bus: CameraBus) => {
              // Without refreshes the last position may be old, so it is not offered.
              const coordinates: [number, number] | null = busCameras.isWatching
                ? (busCameras.buses.find((candidate: CameraBusStatus) => candidate.identifier === bus.identifier)?.coordinates ?? null)
                : null;
              const approach: ApproachingBus | undefined = busCameras.approachingBuses.find((approachingBus: ApproachingBus) => approachingBus.identifier === bus.identifier);
              return (
                <BusCameraVideo
                  key={bus.identifier}
                  sessionKey={sessionKey}
                  busIdentifier={bus.identifier}
                  title={bus.label}
                  map={props.map}
                  isNearPoint={approach?.isNear || props.nearIncidentIdentifiers.includes(bus.identifier)}
                  isArriving={approach?.isArriving || props.arrivingIdentifiers.includes(bus.identifier)}
                  isChosen={bus.identifier === props.chosenIdentifier}
                  channelCount={bus.channelCount}
                  playRequest={props.playRequests[bus.identifier] ?? 0}
                  onLocate={coordinates ? () => props.onLocate(bus.identifier, coordinates) : null}
                  onClose={() => props.onCloseCamera(bus.identifier)}
                />
              );
            })}
          </div>
        ) : (
          // Only seen under the list of buses: with neither that nor a camera, src/App.tsx hides the drawer.
          <div className="small muted drawer-empty">
            Tocá un bus de la lista para ir a él y después tocalo en el mapa para ver su cámara.
          </div>
        )}
      </div>
    </aside>
  );
});
