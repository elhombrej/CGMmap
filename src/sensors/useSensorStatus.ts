// Acyclica sensor status. Polls Apps Script (?src=sensors, handleSensors in apps-script/TravelTimes.gs) every
// two minutes, whether or not the "Sensores Acyclica" switch is on, because a sensor going down (or coming back)
// must always reach the operator. A sensor is "down" when it has not reported for DOWN_AFTER_MILLISECONDS.
// src/App.tsx uses this hook: it shows a toast and a browser notice for each change (`onChange`), and MapView
// draws the down sensors always and every sensor while the switch is on.

import { useEffect, useRef, useState } from "react";
import type { LatitudeLongitude } from "../../shared/types";
import { fetchApiText } from "../api";

// One sensor as the map uses it.
export interface AcyclicaSensor {
  identifier: number;
  name: string;
  coordinates: LatitudeLongitude;
  lastReport: number;
  isDown: boolean;
  // Known to be out of service for good: never alerted, drawn muted.
  isIgnored: boolean;
}

// The raw answer of ?src=sensors.
interface SensorsResponse {
  generatedAt: number;
  sensors: Array<{ id: number; name: string; latitude: number; longitude: number; lastReport: number }>;
}

// A sensor whose state changed between two polls.
export interface SensorChange {
  sensor: AcyclicaSensor;
  hasGoneDown: boolean;
}

export interface SensorStatus {
  sensors: AcyclicaSensor[];
  downCount: number;
  errorMessage: string;
  loadedAt: number | null;
}

const POLL_MILLISECONDS: number = 2 * 60000;
const DOWN_AFTER_MILLISECONDS: number = 15 * 60000;

// Sensors that are always down and can be ignored. Their Acyclica entries have no usable name, so they are
// named here the way the operators know them (matched by Acyclica device id).
const IGNORED_SENSOR_NAMES: Record<number, string> = {
  6510: "Millán y Molinos de Raffo",
  6505: "Millán y Pantaleón Sotelo",
  3503: "FA - Victor Haedo y Acevedo Díaz",
};

// A readable name: the operators' name for ignored sensors, Acyclica's name, or the device number.
function sensorName(identifier: number, acyclicaName: string): string {
  return IGNORED_SENSOR_NAMES[identifier] ?? (acyclicaName && !/^\d+$/.test(acyclicaName) ? acyclicaName : `Sensor ${identifier}`);
}

// Keeps the latest sensor list and calls `onChange` with the sensors that went down or came back since the
// previous poll. The first poll reports the sensors already down (not the ignored ones), so a newly opened
// map shows them once; later polls report only changes.
export function useSensorStatus(onChange: (changes: SensorChange[]) => void): SensorStatus {
  const [status, setStatus] = useState<SensorStatus>({ sensors: [], downCount: 0, errorMessage: "", loadedAt: null });
  const previousDownReference = useRef<Set<number> | null>(null);
  const onChangeReference = useRef(onChange);
  onChangeReference.current = onChange;

  useEffect(() => {
    let isCancelled: boolean = false;
    const poll = async (): Promise<void> => {
      try {
        const answer: SensorsResponse = JSON.parse(await fetchApiText("sensors", {}, 30000));
        if (isCancelled) return;
        const now: number = Date.now();
        const sensors: AcyclicaSensor[] = answer.sensors.map((raw) => ({
          identifier: raw.id,
          name: sensorName(raw.id, raw.name),
          coordinates: [raw.latitude, raw.longitude],
          lastReport: raw.lastReport,
          isDown: now - raw.lastReport > DOWN_AFTER_MILLISECONDS,
          isIgnored: raw.id in IGNORED_SENSOR_NAMES,
        }));
        const watched: AcyclicaSensor[] = sensors.filter((sensor: AcyclicaSensor) => !sensor.isIgnored);
        const downNow: Set<number> = new Set(watched.filter((sensor: AcyclicaSensor) => sensor.isDown).map((sensor: AcyclicaSensor) => sensor.identifier));
        const previousDown: Set<number> = previousDownReference.current ?? new Set();
        const changes: SensorChange[] = watched
          .filter((sensor: AcyclicaSensor) => downNow.has(sensor.identifier) !== previousDown.has(sensor.identifier))
          .map((sensor: AcyclicaSensor) => ({ sensor, hasGoneDown: downNow.has(sensor.identifier) }));
        previousDownReference.current = downNow;
        setStatus({ sensors, downCount: downNow.size, errorMessage: "", loadedAt: now });
        if (changes.length) onChangeReference.current(changes);
      } catch (error) {
        if (!isCancelled) setStatus((previous: SensorStatus) => ({ ...previous, errorMessage: error instanceof Error ? error.message : String(error) }));
      }
    };
    void poll();
    const timer: number = window.setInterval(() => void poll(), POLL_MILLISECONDS);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return status;
}
