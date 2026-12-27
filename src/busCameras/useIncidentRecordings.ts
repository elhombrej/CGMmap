// Records by itself what the camera buses see when they pass by an accident or a stopped vehicle, with nothing open,
// and shares the videos between the computers. src/App.tsx passes the buses on their way to each incident
// (src/busCameras/useIncidentApproaches.ts), and src/components/IncidentRecordings.tsx lists the videos in the detail.
//
// A recording starts when a moving bus is about to arrive and ends some seconds after it left the point behind. Each
// incident gets three at most, some minutes apart, one bus at a time. They are deleted 12 hours after they were made,
// whatever became of the incident.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TrackedEvent } from "../../shared/types";
import { startBackgroundTimer } from "../backgroundTimer";
import { recordDiagnostic } from "../diagnosticLog";
import { incidentIdentifiersOf } from "../waze/eventGroups";
import { MAXIMUM_OPEN_BUS_CAMERAS } from "../settings";
import {
  deleteIncidentRecording, isRecordingOf, listIncidentRecordings, MAXIMUM_RECORDINGS_PER_INCIDENT, readRecordingContents, saveIncidentRecording,
  type IncidentRecording, type RecordingContents,
} from "./incidentRecordingStore";
import { PassRecording } from "./passRecording";
import { measureDistance } from "./positionEstimate";
import type { RecordingFile } from "./recordingFile";
import { claimIncident, fetchSharedRecording, LARGEST_SHARED_BYTES, sendRecording, syncRecordings, type SharedRecording } from "./recordingShare";
import { describeRoute } from "./useBusCameras";
import { pointOfIncident, type ApproachingCameraBus, type IncidentApproaches } from "./useIncidentApproaches";
import { buildVideoTrack, reportsOf, type BusReport, type TrackPoint } from "./videoTrack";

// How near the bus must be, along its route. Its position is up to a minute old, so what it may have travelled since
// is taken off.
const START_METERS: number = 400;
const LIKELY_SPEED_METERS_PER_SECOND: number = 5;
// A bus that moved this recently is at a red light or a stop, not parked.
const STANDING_LIMIT_MILLISECONDS: number = 2 * 60000;
// The point is behind when the bus reports from beyond it by more than the error of a position. From then on the
// recording goes on a little.
const POSITION_ERROR_METERS: number = 30;
const AFTER_POINT_MILLISECONDS: number = 15000;
// A bus that never gets there is let go.
const LONGEST_RECORDING_MILLISECONDS: number = 8 * 60000;
const GAP_BETWEEN_RECORDINGS_MILLISECONDS: number = 5 * 60000;
// Older recordings of the same place are taken for another incident, which gets its own three.
const SAME_INCIDENT_MILLISECONDS: number = 3 * 60 * 60000;
const MAXIMUM_AT_ONCE: number = 2;
// Often enough for a video that another computer asks for not to take long.
const SYNC_MILLISECONDS: number = 20000;
// Held by the page that records, so two tabs of the same browser do not do it twice.
const RECORDER_LOCK_NAME: string = "cgm-incident-recorder";

interface ActiveRecording {
  incident: TrackedEvent;
  approach: ApproachingCameraBus;
  startedAt: number;
  pass: PassRecording;
  cancelTimer: () => void;
}

export interface ListedRecording extends IncidentRecording {
  // Whether the video is in this computer. If not, another one has it.
  isHere: boolean;
  // Whether it can be watched now.
  isAvailable: boolean;
}

export interface IncidentRecordings {
  // The newest ones of an incident, three at most.
  recordingsOf: (incident: TrackedEvent) => ListedRecording[];
  // The bus that is recording the incident now ("COETC-0022"), or "".
  recordingBusOf: (incident: TrackedEvent) => string;
  isRecording: boolean;
  // Brings the video, from another computer when it is not here. Rejects with a message for the operator.
  openRecording: (recording: ListedRecording) => Promise<RecordingContents>;
}

interface IncidentRecordingsOptions {
  // Whether this computer records.
  isOn: boolean;
  sessionKey: string | null;
  incidents: TrackedEvent[];
  approaches: IncidentApproaches;
  openCameraCount: number;
  // Whether the recordings of an incident are in view, so the list of the other computers is needed.
  isListInView: boolean;
}

function isSameIncident(first: TrackedEvent, second: TrackedEvent): boolean {
  const identifiers: string[] = incidentIdentifiersOf(first, first.identifier);
  return incidentIdentifiersOf(second, second.identifier).some((identifier: string) => identifiers.includes(identifier));
}

// When the bus reported from beyond the point, or null while it did not.
function findPassingTime({ approach, startedAt }: ActiveRecording, approaches: IncidentApproaches, incident: TrackedEvent): number | null {
  const reports: BusReport[] = reportsOf(approach.bus.identifier).filter((report: BusReport) => report.at >= approach.bus.reportedAt);
  if (approach.path.length) {
    const startDistance: number = approach.pointDistance - approach.distanceLeft;
    const beyond: BusReport | undefined = reports.find((report: BusReport) => (measureDistance(approach.path, report, startDistance) ?? 0) > approach.pointDistance + POSITION_ERROR_METERS);
    return beyond?.at ?? null;
  }
  // Without a drawing of the route: when it no longer heads there.
  const latest: BusReport | undefined = reports[reports.length - 1];
  const isStillComing: boolean = approaches.busesByIncident.get(incident.identifier)?.some(({ bus }: ApproachingCameraBus) => bus.identifier === approach.bus.identifier) ?? true;
  return latest && latest.at > startedAt && !isStillComing ? latest.at : null;
}

export function useIncidentRecordings({ isOn, sessionKey, incidents, approaches, openCameraCount, isListInView }: IncidentRecordingsOptions): IncidentRecordings {
  const [ownRecordings, setOwnRecordings] = useState<IncidentRecording[]>([]);
  const [sharedRecordings, setSharedRecordings] = useState<SharedRecording[]>([]);
  const [activeRecordings, setActiveRecordings] = useState<ActiveRecording[]>([]);
  const activeReference = useRef<ActiveRecording[]>([]);

  const listedRecordings: ListedRecording[] = useMemo(() => {
    const ownIdentifiers: Set<string> = new Set(ownRecordings.map((recording: IncidentRecording) => recording.identifier));
    return [
      ...ownRecordings.map((recording: IncidentRecording) => ({ ...recording, isHere: true, isAvailable: true })),
      ...sharedRecordings
        .filter((recording: SharedRecording) => !ownIdentifiers.has(recording.identifier))
        .map((recording: SharedRecording) => ({ ...recording, isHere: false, isAvailable: recording.isAvailable && recording.byteLength <= LARGEST_SHARED_BYTES })),
    ].sort((first: ListedRecording, second: ListedRecording) => second.startedAt - first.startedAt);
  }, [ownRecordings, sharedRecordings]);
  const listedReference = useRef<ListedRecording[]>(listedRecordings);
  listedReference.current = listedRecordings;

  // Also deletes the ones whose time is over.
  const readOwnRecordings = useCallback(async (): Promise<IncidentRecording[]> => {
    const recordings: IncidentRecording[] = await listIncidentRecordings();
    setOwnRecordings((previous: IncidentRecording[]) => (previous.map((recording: IncidentRecording) => recording.identifier).join() === recordings.map((recording: IncidentRecording) => recording.identifier).join() ? previous : recordings));
    return recordings;
  }, []);

  // Keeps the lists up to date, and sends the videos that other computers wait for.
  const needsOthers: boolean = isOn || isListInView;
  const isSendingReference = useRef<boolean>(false);
  const [syncRequest, setSyncRequest] = useState<number>(0);
  useEffect(() => {
    let isCancelled: boolean = false;
    let cancelTimer: () => void = () => undefined;
    const send = async (identifier: string): Promise<void> => {
      if (isSendingReference.current) return;
      isSendingReference.current = true;
      try {
        const contents: RecordingContents | null = await readRecordingContents(identifier);
        if (contents) await sendRecording(identifier, contents);
        recordDiagnostic(`grabación enviada a otra computadora: ${Math.round((contents?.video.size ?? 0) / 1024)} KB`);
      } catch (error) {
        recordDiagnostic(`enviar grabación: ${String(error)}`);
      } finally {
        isSendingReference.current = false;
      }
    };
    const sync = async (): Promise<void> => {
      try {
        const held: IncidentRecording[] = await readOwnRecordings();
        if (needsOthers || held.length) {
          const answer = await syncRecordings(held);
          if (isCancelled) return;
          setSharedRecordings(answer.recordings);
          answer.toSend.forEach((identifier: string) => void send(identifier));
        }
      } catch {
        // Tried again in the next round.
      }
      if (!isCancelled) cancelTimer = startBackgroundTimer(() => void sync(), SYNC_MILLISECONDS);
    };
    void sync();
    return () => {
      isCancelled = true;
      cancelTimer();
    };
  }, [needsOthers, readOwnRecordings, syncRequest]);

  // Only one page of the browser records.
  const [isRecorder, setIsRecorder] = useState<boolean>(false);
  useEffect(() => {
    if (!isOn) return;
    if (!navigator.locks) {
      setIsRecorder(true);
      return () => setIsRecorder(false);
    }
    const abortController: AbortController = new AbortController();
    let release: () => void = () => undefined;
    navigator.locks
      .request(RECORDER_LOCK_NAME, { signal: abortController.signal }, () => {
        setIsRecorder(true);
        return new Promise<void>((resolve) => { release = resolve; });
      })
      .catch(() => undefined);
    return () => {
      abortController.abort();
      release();
      setIsRecorder(false);
    };
  }, [isOn]);

  const changeActive = useCallback((next: ActiveRecording[]): void => {
    activeReference.current = next;
    setActiveRecordings(next);
  }, []);

  // Ends a recording and saves it, unless it was ended before.
  const finish = useCallback(async (active: ActiveRecording, endAt: number): Promise<void> => {
    if (!activeReference.current.includes(active)) return;
    changeActive(activeReference.current.filter((other: ActiveRecording) => other !== active));
    active.cancelTimer();
    const { incident, approach } = active;
    const { bus } = approach;
    try {
      const file: RecordingFile | null = await active.pass.stop(endAt);
      recordDiagnostic(`grabación automática de ${bus.identifier}: ${file ? `${Math.round(file.durationMilliseconds / 1000)} s, ${Math.round(file.video.size / 1024)} KB` : "sin video"}`);
      if (!file) return;
      const track: TrackPoint[] = buildVideoTrack(reportsOf(bus.identifier), approach.path, file.clockMarks);
      const recording: IncidentRecording = {
        identifier: crypto.randomUUID(),
        incidentIdentifiers: incidentIdentifiersOf(incident, incident.identifier),
        kind: incident.kind,
        coordinates: pointOfIncident(incident),
        street: incident.street,
        busIdentifier: bus.identifier,
        busLabel: String(bus.busNumber),
        route: describeRoute(bus),
        startedAt: file.startedAt,
        durationMilliseconds: file.durationMilliseconds,
        byteLength: file.video.size,
      };
      await saveIncidentRecording(recording, { video: file.video, track });
      // A new incident where there was another: the old videos make room.
      const recordings: IncidentRecording[] = await listIncidentRecordings();
      await Promise.all(recordings.filter((other: IncidentRecording) => isRecordingOf(other, incident)).slice(MAXIMUM_RECORDINGS_PER_INCIDENT).map((other: IncidentRecording) => deleteIncidentRecording(other.identifier)));
    } catch (error) {
      recordDiagnostic(`guardar grabación automática: ${String(error)}`);
    }
    setSyncRequest((previous: number) => previous + 1);
  }, [changeActive]);

  // The operator's own cameras come first: the browser opens six videos at most from the server.
  useEffect(() => {
    if (openCameraCount + activeReference.current.length <= MAXIMUM_OPEN_BUS_CAMERAS) return;
    const [latest]: ActiveRecording[] = activeReference.current.slice(-1);
    if (latest) void finish(latest, Date.now());
  }, [openCameraCount, activeRecordings, finish]);

  // When the last recording of each incident started, also of the ones that brought nothing.
  const attemptsReference = useRef<Array<{ incident: TrackedEvent; at: number }>>([]);
  const isClaimingReference = useRef<boolean>(false);
  // When each bus was last seen moving.
  const lastMovedAtReference = useRef<Map<string, number>>(new Map());
  // Read by the check below, which must only run when there is news of the buses.
  const latestReference = useRef({ incidents, openCameraCount, sessionKey });
  latestReference.current = { incidents, openCameraCount, sessionKey };
  const canRecord: boolean = isOn && isRecorder && Boolean(sessionKey);
  useEffect(() => {
    if (!canRecord) {
      activeReference.current.forEach((active: ActiveRecording) => void finish(active, Date.now()));
      return;
    }
    if (!approaches.checkedAt) return;
    const now: number = Date.now();

    activeReference.current.forEach((active: ActiveRecording) => {
      const passedAt: number | null = findPassingTime(active, approaches, active.incident);
      if (passedAt === null) return;
      const endAt: number = passedAt + AFTER_POINT_MILLISECONDS;
      active.cancelTimer();
      active.cancelTimer = startBackgroundTimer(() => void finish(active, endAt), Math.max(0, endAt - now));
    });

    const wantsRecording = (incident: TrackedEvent): boolean => {
      if (activeReference.current.some((active: ActiveRecording) => isSameIncident(active.incident, incident))) return false;
      const recordings: ListedRecording[] = listedReference.current.filter((recording: ListedRecording) => now - recording.startedAt < SAME_INCIDENT_MILLISECONDS && isRecordingOf(recording, incident));
      if (recordings.length >= MAXIMUM_RECORDINGS_PER_INCIDENT) return false;
      const lastStarts: number[] = [...recordings.map((recording: ListedRecording) => recording.startedAt), ...attemptsReference.current.filter((attempt) => isSameIncident(attempt.incident, incident)).map((attempt) => attempt.at)];
      return now - Math.max(0, ...lastStarts) >= GAP_BETWEEN_RECORDINGS_MILLISECONDS;
    };
    const isArriving = ({ bus, distanceLeft }: ApproachingCameraBus): boolean => {
      // The position of a bus with an open camera is already an estimate of where it is now.
      const age: number = bus.glideMilliseconds === undefined ? Math.max(0, now - bus.reportedAt) : 0;
      const likelyDistance: number = distanceLeft - (LIKELY_SPEED_METERS_PER_SECOND * age) / 1000;
      return likelyDistance <= START_METERS && likelyDistance >= 0 && now - (lastMovedAtReference.current.get(bus.identifier) ?? 0) <= STANDING_LIMIT_MILLISECONDS;
    };
    approaches.busesByIncident.forEach((approachingBuses: ApproachingCameraBus[]) => approachingBuses.forEach(({ bus }: ApproachingCameraBus) => {
      if (bus.speed) lastMovedAtReference.current.set(bus.identifier, bus.reportedAt);
    }));

    const start = async (): Promise<void> => {
      isClaimingReference.current = true;
      try {
        for (const incident of latestReference.current.incidents) {
          // One connection is left free for the camera that the operator may open next.
          if (activeReference.current.length >= MAXIMUM_AT_ONCE || latestReference.current.openCameraCount + activeReference.current.length >= MAXIMUM_OPEN_BUS_CAMERAS - 1) return;
          const approach: ApproachingCameraBus | undefined = approaches.busesByIncident.get(incident.identifier)?.find(isArriving);
          if (!approach || !wantsRecording(incident)) continue;
          attemptsReference.current = [...attemptsReference.current.filter((attempt) => now - attempt.at < GAP_BETWEEN_RECORDINGS_MILLISECONDS), { incident, at: now }];
          const currentSessionKey: string | null = latestReference.current.sessionKey;
          if (!(await claimIncident(incidentIdentifiersOf(incident, incident.identifier))) || !currentSessionKey) continue;
          const active: ActiveRecording = { incident, approach, startedAt: Date.now(), pass: new PassRecording(currentSessionKey, approach.bus.identifier), cancelTimer: () => undefined };
          active.cancelTimer = startBackgroundTimer(() => void finish(active, Date.now()), LONGEST_RECORDING_MILLISECONDS);
          changeActive([...activeReference.current, active]);
          recordDiagnostic(`grabación automática de ${approach.bus.identifier}: empieza a ${Math.round(approach.distanceLeft)} m del incidente`);
        }
      } finally {
        isClaimingReference.current = false;
      }
    };
    if (!isClaimingReference.current) void start();
  }, [canRecord, approaches, finish, changeActive]);

  // Closing the page or leaving the map loses what was being recorded.
  useEffect(() => () => activeReference.current.forEach((active: ActiveRecording) => {
    active.cancelTimer();
    void active.pass.stop(0);
  }), []);

  const openRecording = useCallback(async (recording: ListedRecording): Promise<RecordingContents> => {
    const own: RecordingContents | null = await readRecordingContents(recording.identifier);
    if (own) return own;
    const contents: RecordingContents = await fetchSharedRecording(recording.identifier);
    const { isHere: _isHere, isAvailable: _isAvailable, ...details } = recording;
    // From now on this computer has it too.
    await saveIncidentRecording(details, contents).catch((error: unknown) => recordDiagnostic(`guardar grabación recibida: ${String(error)}`));
    setSyncRequest((previous: number) => previous + 1);
    return contents;
  }, []);

  return useMemo(
    () => ({
      recordingsOf: (incident: TrackedEvent) => listedRecordings.filter((recording: ListedRecording) => isRecordingOf(recording, incident)).slice(0, MAXIMUM_RECORDINGS_PER_INCIDENT),
      recordingBusOf: (incident: TrackedEvent) => String(activeRecordings.find((active: ActiveRecording) => isSameIncident(active.incident, incident))?.approach.bus.busNumber ?? ""),
      isRecording: activeRecordings.length > 0,
      openRecording,
    }),
    [listedRecordings, activeRecordings, openRecording],
  );
}
