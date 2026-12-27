// Where a bus was at each moment of a recorded video, so the map can show it while the video plays
// (src/components/RecordingPlayer.tsx).
//
// Every bus reports its position about once a minute. This file remembers those reports for the last hour
// (src/busCameras/useBusCameras.ts passes them), and between two of them it moves the bus along its route at an even
// speed. After the fact both ends are known, so this is closer to the truth than the live estimate of
// src/busCameras/positionEstimate.ts, but a wait at a red light is still spread over the whole minute.

import type { LatitudeLongitude } from "../../shared/types";
import { bearingDegrees } from "../buses/busLayer";
import { distanceMeters } from "../map/geometry";
import { cutPath } from "./approachingBuses";
import { measureDistance } from "./positionEstimate";
import type { ClockMark } from "./recordingFile";

// As long as the recording of an open camera (src/busCameras/recordingStore.ts), and a little more to know where it began.
const REMEMBERED_MILLISECONDS: number = 65 * 60000;
const REPORTS_STORAGE_NAME: string = "cgm-bus-camera-reports";
// After the last report the bus is moved on for this long; then it waits.
const LONGEST_EXTENSION_MILLISECONDS: number = 90000;
const HIGHEST_SPEED_METERS_PER_SECOND: number = 20;

export interface BusReport {
  at: number;
  coordinates: LatitudeLongitude;
  heading: number | null;
}

// Where the bus was at a moment of the video, in milliseconds from its start, and the time of the clock then.
export interface TrackPoint extends ClockMark {
  coordinates: LatitudeLongitude;
}

export interface TrackSpot {
  coordinates: LatitudeLongitude;
  // Null while the bus stands still from the start.
  heading: number | null;
  at: number;
}

const reportsByBus: Map<string, BusReport[]> = new Map();
// The route each bus runs now, for the ones that have it (the ones with an open camera).
const pathByBus: Map<string, LatitudeLongitude[]> = new Map();

export function rememberReport(busIdentifier: string, report: BusReport): void {
  const reports: BusReport[] = reportsByBus.get(busIdentifier) ?? [];
  if (reports.length && report.at <= reports[reports.length - 1].at) return;
  const oldestKept: number = report.at - REMEMBERED_MILLISECONDS;
  reportsByBus.set(busIdentifier, [...reports.filter((kept: BusReport) => kept.at >= oldestKept), report]);
}

export function reportsOf(busIdentifier: string): BusReport[] {
  return reportsByBus.get(busIdentifier) ?? [];
}

export function rememberPath(busIdentifier: string, path: LatitudeLongitude[]): void {
  pathByBus.set(busIdentifier, path);
}

export function pathOf(busIdentifier: string): LatitudeLongitude[] {
  return pathByBus.get(busIdentifier) ?? [];
}

// The reports of the buses with an open camera survive a reload, like their recordings.
export function storeReports(busIdentifiers: string[]): void {
  try {
    localStorage.setItem(REPORTS_STORAGE_NAME, JSON.stringify(busIdentifiers.map((identifier: string) => [identifier, reportsOf(identifier)])));
  } catch {
    // Storage blocked or full: the green bus misses what was before the reload.
  }
}

export function restoreReports(): void {
  try {
    const stored = JSON.parse(localStorage.getItem(REPORTS_STORAGE_NAME) ?? "[]") as Array<[string, BusReport[]]>;
    stored.forEach(([identifier, reports]) => {
      if (!reportsByBus.has(identifier)) reportsByBus.set(identifier, reports.filter((report: BusReport) => Date.now() - report.at < REMEMBERED_MILLISECONDS));
    });
  } catch {
    // Unreadable text: the reports start over.
  }
}

interface TimedPoint {
  at: number;
  coordinates: LatitudeLongitude;
}

// The spots of a stretch, each at its time for a bus that travels it at an even speed.
function spreadInTime(stretch: LatitudeLongitude[], from: number, to: number): TimedPoint[] {
  const distances: number[] = [0];
  for (let index: number = 1; index < stretch.length; index++) distances.push(distances[index - 1] + distanceMeters(stretch[index - 1], stretch[index]));
  const length: number = distances[distances.length - 1];
  return stretch.map((coordinates: LatitudeLongitude, index: number) => ({ coordinates, at: length ? from + ((to - from) * distances[index]) / length : from }));
}

// Joins the reports, along the route where the bus was on it and straight where it was not.
function joinReports(reports: BusReport[], path: LatitudeLongitude[], until: number): TimedPoint[] {
  const points: TimedPoint[] = [{ at: reports[0].at, coordinates: reports[0].coordinates }];
  let distance: number | null = path.length > 1 ? measureDistance(path, reports[0], null) : null;
  let speed: number = 0;
  for (let index: number = 1; index < reports.length; index++) {
    const [previous, report] = [reports[index - 1], reports[index]];
    const nextDistance: number | null = path.length > 1 ? measureDistance(path, report, distance) : null;
    const isAlongPath: boolean = distance !== null && nextDistance !== null && nextDistance > distance;
    const straightDistance: number = distanceMeters(previous.coordinates, report.coordinates);
    const advance: number = isAlongPath ? nextDistance! - distance! : straightDistance;
    const seconds: number = (report.at - previous.at) / 1000;
    // A detour many times longer than the straight line is another pass of the route, not where the bus went.
    const isBelievable: boolean = isAlongPath && advance / seconds <= HIGHEST_SPEED_METERS_PER_SECOND;
    const stretch: LatitudeLongitude[] = isBelievable ? cutPath(path, distance!, nextDistance!) : [previous.coordinates, report.coordinates];
    points.push(...spreadInTime(stretch, previous.at, report.at));
    speed = isBelievable ? advance / seconds : 0;
    distance = nextDistance;
  }
  const last: BusReport = reports[reports.length - 1];
  const extension: number = Math.min(until - last.at, LONGEST_EXTENSION_MILLISECONDS);
  if (extension > 0 && distance !== null && speed > 0) points.push(...spreadInTime(cutPath(path, distance, distance + (speed * extension) / 1000), last.at, last.at + extension));
  return points;
}

// The value at a moment, on the straight line between its two neighbours; the nearest end outside them.
function interpolate<Item>(items: Item[], timeOf: (item: Item) => number, time: number, mix: (first: Item, second: Item, fraction: number) => Item): Item {
  const nextIndex: number = items.findIndex((item: Item) => timeOf(item) >= time);
  if (nextIndex === -1) return items[items.length - 1];
  if (nextIndex === 0) return items[0];
  const [previous, next] = [items[nextIndex - 1], items[nextIndex]];
  const gap: number = timeOf(next) - timeOf(previous);
  return mix(previous, next, gap ? (time - timeOf(previous)) / gap : 1);
}

function mixNumbers(first: number, second: number, fraction: number): number {
  return first + (second - first) * fraction;
}

function mixCoordinates(first: LatitudeLongitude, second: LatitudeLongitude, fraction: number): LatitudeLongitude {
  return [mixNumbers(first[0], second[0], fraction), mixNumbers(first[1], second[1], fraction)];
}

// The track of a bus in the time of a video. Empty when nothing is known of where the bus was.
export function buildVideoTrack(reports: BusReport[], path: LatitudeLongitude[], clockMarks: ClockMark[]): TrackPoint[] {
  const [startAt, endAt] = [clockMarks[0].at, clockMarks[clockMarks.length - 1].at];
  // From the last report before the video to the first one after it.
  const firstIndex: number = Math.max(0, reports.findIndex((report: BusReport) => report.at > startAt) - 1);
  const afterIndex: number = reports.findIndex((report: BusReport) => report.at >= endAt);
  const usedReports: BusReport[] = reports.slice(reports.some((report: BusReport) => report.at > startAt) ? firstIndex : -1, afterIndex === -1 ? undefined : afterIndex + 1);
  if (!usedReports.length) return [];
  const points: TimedPoint[] = joinReports(usedReports, path, endAt);
  const times: number[] = [...clockMarks.map((mark: ClockMark) => mark.at), ...points.map((point: TimedPoint) => point.at).filter((at: number) => at > startAt && at < endAt)].sort((first: number, second: number) => first - second);
  return times.map((at: number) => ({
    at,
    position: interpolate(clockMarks, (mark: ClockMark) => mark.at, at, (first: ClockMark, second: ClockMark, fraction: number) => ({ at, position: mixNumbers(first.position, second.position, fraction) })).position,
    coordinates: interpolate(points, (point: TimedPoint) => point.at, at, (first: TimedPoint, second: TimedPoint, fraction: number) => ({ at, coordinates: mixCoordinates(first.coordinates, second.coordinates, fraction) })).coordinates,
  }));
}

// Where the bus was at a moment of the video, in milliseconds from its start.
export function findTrackSpot(track: TrackPoint[], position: number): TrackSpot {
  const { at, coordinates }: TrackPoint = interpolate(track, (point: TrackPoint) => point.position, position, (first: TrackPoint, second: TrackPoint, fraction: number) => ({
    position, at: mixNumbers(first.at, second.at, fraction), coordinates: mixCoordinates(first.coordinates, second.coordinates, fraction),
  }));
  // The direction of the stretch it is on; where it stands still, of the last one it travelled.
  let heading: number | null = null;
  for (let index: number = 1; index < track.length; index++) {
    const [previous, next] = [track[index - 1], track[index]];
    if (heading !== null && previous.position >= position) break;
    if (distanceMeters(previous.coordinates, next.coordinates) > 1) heading = bearingDegrees(previous.coordinates, next.coordinates);
  }
  return { at, coordinates, heading };
}
