// "Solo calles con ómnibus" (Waze options of the left sidebar, settings.slowTrafficBusStreetsOnly, on by default): a demora
// is announced only on a street where buses run. The routes are the ones of the "Líneas de transporte" layer, asked to the
// IM's GeoServer (src/transport/transportLines.ts), which answers only inside the Intendencia's network. src/App.tsx puts
// this hook between findSlowTraffic and useSlowTrafficNotices (src/waze/useSlowTrafficNotices.ts).
//
// A queue on a side street also touches the avenue at its corner, so passing near a route is not enough: the same route
// must be found at two points in a row of the queue, which happens only when buses go along it.

import { useEffect, useMemo, useRef, useState } from "react";
import type { LatitudeLongitude } from "../../shared/types";
import { recordDiagnostic } from "../diagnosticLog";
import { distanceMeters } from "../map/geometry";
import { fetchTransportVariantCodes } from "../transport/transportLines";
import type { SlowTraffic } from "./useSlowTrafficNotices";

// A queue is checked at both ends and at points between them about this far apart, up to MAXIMUM_CHECKED_POINTS.
const CHECK_STEP_METERS: number = 100;
const MAXIMUM_CHECKED_POINTS: number = 8;

interface Verdict {
  isOnBusStreet: boolean;
  // The server did not answer. The demora is announced, so a failure never hides one, and it is asked again.
  hasFailed: boolean;
}

// The routes by each point already asked for. They do not change while the page is open.
const variantCodesByPoint: Map<string, Promise<string[]>> = new Map();

function keyOfPoints(points: LatitudeLongitude[]): string {
  return points.map(([latitude, longitude]: LatitudeLongitude) => `${latitude.toFixed(4)},${longitude.toFixed(4)}`).join(";");
}

function variantCodesAt(point: LatitudeLongitude): Promise<string[]> {
  const key: string = keyOfPoints([point]);
  const known: Promise<string[]> | undefined = variantCodesByPoint.get(key);
  if (known) return known;
  const asked: Promise<string[]> = fetchTransportVariantCodes(point);
  variantCodesByPoint.set(key, asked);
  asked.catch(() => variantCodesByPoint.delete(key));
  return asked;
}

// Points evenly spaced along a line, with both ends. A driver's report has a single point.
export function pointsToCheck(line: LatitudeLongitude[]): LatitudeLongitude[] {
  const lengths: number[] = line.slice(1).map((end: LatitudeLongitude, index: number) => distanceMeters(line[index], end));
  const totalLength: number = lengths.reduce((sum: number, length: number) => sum + length, 0);
  if (!totalLength) return line.slice(0, 1);
  const stepCount: number = Math.min(MAXIMUM_CHECKED_POINTS - 1, Math.max(1, Math.round(totalLength / CHECK_STEP_METERS)));
  return Array.from({ length: stepCount + 1 }, (_, step: number): LatitudeLongitude => {
    let remaining: number = (totalLength * step) / stepCount;
    let index: number = 0;
    while (index < lengths.length - 1 && remaining > lengths[index]) {
      remaining -= lengths[index];
      index += 1;
    }
    const ratio: number = lengths[index] ? Math.min(1, remaining / lengths[index]) : 0;
    const [start, end]: LatitudeLongitude[] = [line[index], line[index + 1]];
    return [start[0] + (end[0] - start[0]) * ratio, start[1] + (end[1] - start[1]) * ratio];
  });
}

// `codesByPoint` has the routes at each point of pointsToCheck, in the same order.
export function runsAlongBusRoute(codesByPoint: string[][]): boolean {
  if (codesByPoint.length === 1) return codesByPoint[0].length > 0;
  return codesByPoint.slice(1).some((codes: string[], index: number) => codes.some((code: string) => codesByPoint[index].includes(code)));
}

async function checkLine(line: LatitudeLongitude[]): Promise<Verdict> {
  try {
    return { isOnBusStreet: runsAlongBusRoute(await Promise.all(pointsToCheck(line).map(variantCodesAt))), hasFailed: false };
  } catch (error: unknown) {
    recordDiagnostic(`recorridos de una demora: ${String(error)}`);
    return { isOnBusStreet: true, hasFailed: true };
  }
}

// Takes away `canBeAnnounced` from what is not on a street with buses. What has no answer yet waits without a notice.
// `canReachRoutes` is null until App knows it; where the routes are out of reach, every street notifies.
export function useBusStreetNotices(slowTraffic: SlowTraffic[] | null, busStreetsOnly: boolean, canReachRoutes: boolean | null): SlowTraffic[] | null {
  // By points and also by Waze identifier: a queue that grows keeps its last verdict while its new shape is asked.
  const verdictsReference = useRef<Map<string, Verdict>>(new Map());
  const pendingReference = useRef<Set<string>>(new Set());
  const [answerCount, setAnswerCount] = useState<number>(0);
  const isChecking: boolean = busStreetsOnly && canReachRoutes === true;

  useEffect(() => {
    if (!isChecking || !slowTraffic) return;
    const linesToAsk: Map<string, { line: LatitudeLongitude[]; identifier: string }> = new Map();
    slowTraffic.forEach(({ canBeAnnounced, points, selection }: SlowTraffic) => {
      const key: string = keyOfPoints(points);
      const verdict: Verdict | undefined = verdictsReference.current.get(key);
      if (canBeAnnounced && !pendingReference.current.has(key) && (!verdict || verdict.hasFailed)) linesToAsk.set(key, { line: points, identifier: selection.identifier });
      else if (verdict) verdictsReference.current.set(selection.identifier, verdict);
    });
    if (!linesToAsk.size) return;
    linesToAsk.forEach((_asked, key: string) => pendingReference.current.add(key));
    // Together, so several new demoras still come as one summary (announceSlowTraffic in App).
    void Promise.all([...linesToAsk].map(async ([key, { line, identifier }]) => {
      const verdict: Verdict = await checkLine(line);
      verdictsReference.current.set(key, verdict).set(identifier, verdict);
      pendingReference.current.delete(key);
    })).then(() => {
      const verdicts: Array<Verdict | undefined> = [...linesToAsk.keys()].map((key: string) => verdictsReference.current.get(key));
      recordDiagnostic(`demoras en calles con ómnibus: ${verdicts.filter((verdict) => verdict?.isOnBusStreet && !verdict.hasFailed).length} de ${verdicts.length}; sin respuesta: ${verdicts.filter((verdict) => verdict?.hasFailed).length}`);
      setAnswerCount((count: number) => count + 1);
    });
  }, [slowTraffic, isChecking]);

  return useMemo(() => {
    if (!busStreetsOnly || canReachRoutes === false) return slowTraffic;
    if (!slowTraffic || canReachRoutes === null) return null;
    const isOnBusStreet = ({ points, selection }: SlowTraffic): boolean =>
      (verdictsReference.current.get(keyOfPoints(points)) ?? verdictsReference.current.get(selection.identifier))?.isOnBusStreet ?? false;
    return slowTraffic.map((slow: SlowTraffic) => ({ ...slow, canBeAnnounced: slow.canBeAnnounced && isOnBusStreet(slow) }));
    // `answerCount` re-reads the verdicts, which live in a reference.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slowTraffic, busStreetsOnly, canReachRoutes, answerCount]);
}
