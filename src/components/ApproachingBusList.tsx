// The buses on their way to the selected incident, controller or traffic light, nearest first, or why there are none. A click on a bus goes to it on
// the map. src/App.tsx puts this list in the detail drawer; with "Detalle en ventana flotante" there is no such drawer,
// and src/components/BusCamerasDrawer.tsx shows it above the videos. The data comes from
// src/busCameras/useBusCameras.ts.

import type { ReactElement } from "react";
import type { ApproachingBus, BusCameras } from "../busCameras/useBusCameras";
import { Icon } from "../icons";

interface ApproachingBusListProps {
  busCameras: BusCameras;
  // The bus marked on the map.
  chosenIdentifier: string | null;
  onLocate: (identifier: string, coordinates: [number, number]) => void;
}

export function ApproachingBusList({ busCameras, chosenIdentifier, onLocate }: ApproachingBusListProps): ReactElement | null {
  const { approachingBuses, approachingSummary, hasNoApproachingBuses, pointLinesNote } = busCameras;
  if (hasNoApproachingBuses) {
    return <div className={`status-line approaching-none ${approachingSummary.isError ? "is-error" : ""}`} role="status">{approachingSummary.message}</div>;
  }
  if (!approachingBuses.length) return null;
  return (
    <section className="approaching-buses" aria-label="Buses que van al punto">
      <h3 className="approaching-buses-title">Van al punto · {approachingBuses.length}{pointLinesNote}</h3>
      {approachingBuses.map((bus: ApproachingBus) => (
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
