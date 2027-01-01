// The buses on their way to the selected incident, controller or traffic light, nearest first, or why there are none. A click on a bus goes to it on
// the map. src/App.tsx puts this list in the detail drawer; with "Detalle en ventana flotante" there is no such drawer,
// and src/components/BusCamerasDrawer.tsx shows it above the videos. The data comes from
// src/busCameras/useBusCameras.ts.

import { useState, type ReactElement, type ReactNode } from "react";
import type { ApproachingBus, BusCameras } from "../busCameras/useBusCameras";
import { Icon } from "../icons";

interface ApproachingBusListProps {
  busCameras: BusCameras;
  // The bus marked on the map.
  chosenIdentifier: string | null;
  // In "Detalle" it is a section that folds, like "Grabaciones".
  isFoldable?: boolean;
  onLocate: (identifier: string, coordinates: [number, number]) => void;
}

export function ApproachingBusList({ busCameras, chosenIdentifier, isFoldable = false, onLocate }: ApproachingBusListProps): ReactElement | null {
  const { approachingBuses, approachingSummary, hasNoApproachingBuses, pointLines } = busCameras;
  // The buses are shown from the start; the lines of the point, when no bus is coming, only after a click.
  const [isBusListOpen, setIsBusListOpen] = useState<boolean>(true);
  const [isLineListOpen, setIsLineListOpen] = useState<boolean>(false);
  if (hasNoApproachingBuses) {
    const { message, isError } = approachingSummary;
    if (!isFoldable) return <div className={`status-line approaching-none ${isError ? "is-error" : ""}`} role="status">{message}{pointLines && ` ${pointLines}.`}</div>;
    const title: string = message.replace(/\.$/, "");
    return (
      <section className={`approaching-empty ${isError ? "is-error" : ""}`} aria-label="Buses con cámara">
        {pointLines
          ? <FoldingTitle isOpen={isLineListOpen} onChangeOpen={setIsLineListOpen}>{title}</FoldingTitle>
          : <h3 className="approaching-buses-title" role="status">{title}</h3>}
        {pointLines && isLineListOpen && <p className="approaching-lines">{pointLines}</p>}
      </section>
    );
  }
  if (!approachingBuses.length) return null;
  const title: string = `Van al punto · ${approachingBuses.length}`;
  return (
    <section className="approaching-buses" aria-label="Buses que van al punto">
      {isFoldable
        ? <FoldingTitle isOpen={isBusListOpen} onChangeOpen={setIsBusListOpen}>{title}</FoldingTitle>
        : <h3 className="approaching-buses-title">{title}</h3>}
      {(!isFoldable || isBusListOpen) && approachingBuses.map((bus: ApproachingBus) => (
        <button
          key={bus.identifier}
          type="button"
          className={`approaching-bus ${bus.identifier === chosenIdentifier ? "is-chosen" : ""}`}
          onClick={() => onLocate(bus.identifier, bus.coordinates)}
          title="Ver el bus en el mapa"
        >
          <Icon name="bus" size={15} />
          <span className="grow"><strong>{bus.label}</strong> {bus.route}</span>
          <span className="approaching-bus-distance">{bus.distance}</span>
        </button>
      ))}
    </section>
  );
}

// The title of the section in "Detalle": a click shows or hides what is under it.
function FoldingTitle({ isOpen, onChangeOpen, children }: { isOpen: boolean; onChangeOpen: (isOpen: boolean) => void; children: ReactNode }): ReactElement {
  return (
    <button type="button" className="section-toggle" aria-expanded={isOpen} onClick={() => onChangeOpen(!isOpen)}>
      <span className="popup-section-title grow">{children}</span>
      <Icon name={isOpen ? "chevron-down" : "chevron-right"} size={16} className="section-chevron" />
    </button>
  );
}
