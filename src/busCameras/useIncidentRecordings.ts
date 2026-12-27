// Records by itself what the camera buses see when they pass by an accident or a stopped vehicle, with nothing open,
// and gives every computer all the videos in the background, the ones without access to the buses included. src/App.tsx passes the buses on their way to each incident
// (src/busCameras/useIncidentApproaches.ts), and src/components/IncidentRecordings.tsx lists the videos in the detail.
//
// A recording starts when a moving bus is about to arrive and ends some seconds after it left the point behind. Each
// incident gets three at most, some minutes apart, one bus at a time. An incident marked "Visto" is not recorded any more;
// one marked "No ubicable" is, because a bus may be the one that finds it. The points that
// the operator added (src/busCameras/ownPoints.ts) are recorded too, but their videos stay in this computer. They are deleted 12 hours after they were made,
// whatever became of the incident.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TrackedEvent } from "../../shared/types";
import type { BusPosition } from "../buses/busLayer";
import { startBackgroundTimer, waitInBackground } from "../backgroundTimer";
import { recordDiagnostic } from "../diagnosticLog";
import { incidentIdentifiersOf } from "../waze/eventGroups";
import { MAXIMUM_OPEN_BUS_CAMERAS } from "../settings";
import {
  findFingerprint, isOfOwnPoint, isRecordingMissing, isRecordingOf, listIncidentRecordings, MAXIMUM_RECORDINGS_PER_INCIDENT, readRecordingContents, saveIncidentRecording,
  type IncidentRecording, type RecordingContents,
} from "./incidentRecordingStore";
import { isCameraReceiving } from "./openCameraPieces";
import { isOwnPoint } from "./ownPointIdentifier";
import { PassRecording, passCameraKeyOf } from "./passRecording";
import { measureDistance } from "./positionEstimate";
import type { RecordingFile } from "./recordingFile";
import { askForRecordings, claimIncident, downloadRecording, LARGEST_SHARED_BYTES, sendRecording, syncRecordings, type SharedRecording } from "./recordingShare";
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
// The drawn position is an estimate: from this far beyond the point the bus is taken to have passed.
const BEHIND_METERS: number = 80;
const AFTER_POINT_MILLISECONDS: number = 15000;
// A bus that never gets there is let go.
const LONGEST_RECORDING_MILLISECONDS: number = 8 * 60000;
const GAP_BETWEEN_RECORDINGS_MILLISECONDS: number = 5 * 60000;
const MAXIMUM_AT_ONCE: number = 2;
// Often enough for a new video to reach the other computers in about a minute.
const SYNC_MILLISECONDS: number = 20000;
// While a video is on its way, how often to ask whether it is there, and how many are asked for at once.
const ASK_GAP_MILLISECONDS: number = 4000;
const MAXIMUM_ASKED: number = 6;
// A video that arrived damaged is tried again after this.
const RECEPTION_RETRY_MILLISECONDS: number = 2 * 60000;
// Held by the page that records, so two tabs of the same browser do not do it twice.
const RECORDER_LOCK_NAME: string = "cgm-incident-recorder";

interface ActiveRecording {
  incident: TrackedEvent;
  approach: ApproachingCameraBus;
  startedAt: number;
  pass: PassRecording;
  cancelTimer: () => void;
}

// Whether nobody needs more videos of an incident, because an operator already saw it.
function isSeen(incident: TrackedEvent): boolean {
  return incident.review?.status === "confirmed";
}

export interface IncidentRecordings {
  // The ones of an incident that this computer has, newest first, three at most.
  recordingsOf: (incident: TrackedEvent) => IncidentRecording[];
  // How many more are on their way from other computers.
  countIncoming: (incident: TrackedEvent) => number;
  // The bus that is recording the incident now ("COETC-0022"), or "".
  recordingBusOf: (incident: TrackedEvent) => string;
  isRecording: boolean;
  // The buses that are being recorded and have not left the point behind yet.
  arrivingBusIdentifiers: string[];
  // Reads a video from the disk. Rejects with a message for the operator.
  openRecording: (recording: IncidentRecording) => Promise<RecordingContents>;
}

interface IncidentRecordingsOptions {
  // Whether this computer records.
  isOn: boolean;
  sessionKey: string | null;
  incidents: TrackedEvent[];
  approaches: IncidentApproaches;
  // The buses with an open camera.
  openCameraIdentifiers: string[];
  busPositions: BusPosition[];
}

function isSameIncident(first: TrackedEvent, second: TrackedEvent): boolean {
  const identifiers: string[] = incidentIdentifiersOf(first, first.identifier);
  return incidentIdentifiersOf(second, second.identifier).some((identifier: string) => identifiers.includes(identifier));
}

// Whether a recording of another computer is missing here and can be brought now.
function canArrive(recording: SharedRecording, held: IncidentRecording[]): boolean {
  return recording.isAvailable && recording.byteLength <= LARGEST_SHARED_BYTES && isRecordingMissing(recording, held);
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

export function useIncidentRecordings({ isOn, sessionKey, incidents, approaches, openCameraIdentifiers, busPositions }: IncidentRecordingsOptions): IncidentRecordings {
  const [ownRecordings, setOwnRecordings] = useState<IncidentRecording[]>([]);
  const [sharedRecordings, setSharedRecordings] = useState<SharedRecording[]>([]);
  const [activeRecordings, setActiveRecordings] = useState<ActiveRecording[]>([]);
  const activeReference = useRef<ActiveRecording[]>([]);

  // The ones of this computer and the ones that will arrive, for the limit of three per incident.
  const knownRecordings: IncidentRecording[] = useMemo(() => [...ownRecordings, ...sharedRecordings.filter((recording: SharedRecording) => canArrive(recording, ownRecordings))], [ownRecordings, sharedRecordings]);
  const knownReference = useRef<IncidentRecording[]>(knownRecordings);
  knownReference.current = knownRecordings;

  // Also deletes the ones whose time is over.
  const readOwnRecordings = useCallback(async (): Promise<IncidentRecording[]> => {
    const recordings: IncidentRecording[] = await listIncidentRecordings();
    setOwnRecordings((previous: IncidentRecording[]) => (previous.map((recording: IncidentRecording) => recording.identifier).join() === recordings.map((recording: IncidentRecording) => recording.identifier).join() ? previous : recordings));
    return recordings;
  }, []);

  // Keeps the lists up to date and sends the videos that other computers wait for.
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
      // There may be another one to send.
      setSyncRequest((previous: number) => previous + 1);
    };
    const sync = async (): Promise<void> => {
      try {
        const held: IncidentRecording[] = await readOwnRecordings();
        const { recordings, toSend } = await syncRecordings(held.filter((recording: IncidentRecording) => !isOfOwnPoint(recording)));
        if (isCancelled) return;
        setSharedRecordings((previous: SharedRecording[]) => (JSON.stringify(previous) === JSON.stringify(recordings) ? previous : recordings));
        toSend.forEach((identifier: string) => void send(identifier));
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
  }, [readOwnRecordings, syncRequest]);

  // Brings the videos that are missing here, whichever is ready first: the computer that has one of them may have been
  // closed a moment ago. The oldest ones are asked for first, so every computer ends up with the same three.
  const latestSharedReference = useRef<SharedRecording[]>(sharedRecordings);
  latestSharedReference.current = sharedRecordings;
  const receptionFailuresReference = useRef<Map<string, number>>(new Map());
  const isSomethingMissing: boolean = useMemo(() => sharedRecordings.some((recording: SharedRecording) => canArrive(recording, ownRecordings)), [sharedRecordings, ownRecordings]);
  useEffect(() => {
    if (!isSomethingMissing) return;
    let isCancelled: boolean = false;
    // Whether one was brought; another may be ready too.
    const receiveOne = async (): Promise<boolean> => {
      const held: IncidentRecording[] = await readOwnRecordings();
      const wanted: SharedRecording[] = latestSharedReference.current
        .filter((recording: SharedRecording) => canArrive(recording, held) && Date.now() - (receptionFailuresReference.current.get(recording.identifier) ?? 0) > RECEPTION_RETRY_MILLISECONDS)
        .sort((first: SharedRecording, second: SharedRecording) => first.startedAt - second.startedAt)
        .slice(0, MAXIMUM_ASKED);
      if (!wanted.length) return false;
      const parts: Record<string, number> = await askForRecordings(wanted.map((recording: SharedRecording) => recording.identifier));
      const ready: SharedRecording | undefined = wanted.find((recording: SharedRecording) => parts[recording.identifier] > 0);
      if (!ready || isCancelled) return false;
      const { isAvailable: _isAvailable, ...recording } = ready;
      try {
        const isSaved: boolean = await saveIncidentRecording(recording, await downloadRecording(recording, parts[recording.identifier]));
        recordDiagnostic(`grabación recibida de otra computadora: ${Math.round(recording.byteLength / 1024)} KB${isSaved ? "" : ", ya no hacía falta"}`);
      } catch (error) {
        receptionFailuresReference.current.set(recording.identifier, Date.now());
        throw error;
      }
      await readOwnRecordings();
      return true;
    };
    const receiveAll = async (): Promise<void> => {
      while (!isCancelled) {
        const hasReceived: boolean = await receiveOne().catch(async (error: unknown) => {
          recordDiagnostic(`recibir grabación: ${String(error)}`);
          // Without connection there is no hurry.
          await waitInBackground(SYNC_MILLISECONDS);
          return false;
        });
        if (!hasReceived) await waitInBackground(ASK_GAP_MILLISECONDS);
      }
    };
    void receiveAll();
    return () => {
      isCancelled = true;
    };
  }, [isSomethingMissing, readOwnRecordings]);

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

  // Whether it is a point that the operator removed: its video is not wanted any more.
  const incidentsReference = useRef<TrackedEvent[]>(incidents);
  incidentsReference.current = incidents;
  const isRemoved = useCallback((incident: TrackedEvent): boolean => isOwnPoint(incident.identifier) && !incidentsReference.current.some((other: TrackedEvent) => other.identifier === incident.identifier), []);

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
      if (!file || isRemoved(incident)) return;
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
        fingerprint: await findFingerprint(file.video),
      };
      // Another computer may have completed the three meanwhile.
      const isSaved: boolean = isRecordingMissing(recording, knownReference.current) && (await saveIncidentRecording(recording, { video: file.video, track }));
      if (!isSaved) recordDiagnostic("grabación automática descartada: el incidente ya tiene tres");
    } catch (error) {
      recordDiagnostic(`guardar grabación automática: ${String(error)}`);
    }
    setSyncRequest((previous: number) => previous + 1);
  }, [changeActive, isRemoved]);

  // The operator's own cameras come first: the browser opens six videos at most from the server.
  useEffect(() => {
    const withOwnConnection: ActiveRecording[] = activeReference.current.filter(({ approach, pass }: ActiveRecording) => pass.usesOwnConnection && !openCameraIdentifiers.includes(approach.bus.identifier));
    if (openCameraIdentifiers.length + withOwnConnection.length <= MAXIMUM_OPEN_BUS_CAMERAS) return;
    const [latest]: ActiveRecording[] = withOwnConnection.slice(-1);
    if (latest) void finish(latest, Date.now());
  }, [openCameraIdentifiers, activeRecordings, finish]);

  // When the last recording of each incident started, also of the ones that brought nothing.
  const attemptsReference = useRef<Array<{ incident: TrackedEvent; at: number }>>([]);
  const isClaimingReference = useRef<boolean>(false);
  // When each bus was last seen moving.
  const lastMovedAtReference = useRef<Map<string, number>>(new Map());
  // Read by the check below, which must only run when there is news of the buses.
  const latestReference = useRef({ incidents, openCameraIdentifiers, sessionKey });
  latestReference.current = { incidents, openCameraIdentifiers, sessionKey };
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
      const recordings: IncidentRecording[] = knownReference.current.filter((recording: IncidentRecording) => isRecordingOf(recording, incident));
      if (recordings.length >= MAXIMUM_RECORDINGS_PER_INCIDENT) return false;
      const lastStarts: number[] = [...recordings.map((recording: IncidentRecording) => recording.startedAt), ...attemptsReference.current.filter((attempt) => isSameIncident(attempt.incident, incident)).map((attempt) => attempt.at)];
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

    // An open camera needs no other connection. For the rest, one is left free for the camera that the operator may open
    // next.
    const canConnect = ({ bus }: ApproachingCameraBus): boolean => {
      if (isCameraReceiving(passCameraKeyOf(bus.identifier))) return true;
      const connectionCount: number = activeReference.current.filter(({ pass }: ActiveRecording) => pass.usesOwnConnection).length;
      return connectionCount < MAXIMUM_AT_ONCE && latestReference.current.openCameraIdentifiers.length + connectionCount < MAXIMUM_OPEN_BUS_CAMERAS - 1;
    };

    const start = async (): Promise<void> => {
      isClaimingReference.current = true;
      try {
        for (const incident of latestReference.current.incidents) {
          const approach: ApproachingCameraBus | undefined = approaches.busesByIncident.get(incident.identifier)?.find((candidate: ApproachingCameraBus) => isArriving(candidate) && canConnect(candidate));
          if (!approach || isSeen(incident) || !wantsRecording(incident)) continue;
          attemptsReference.current = [...attemptsReference.current.filter((attempt) => now - attempt.at < GAP_BETWEEN_RECORDINGS_MILLISECONDS), { incident, at: now }];
          const currentSessionKey: string | null = latestReference.current.sessionKey;
          // Nobody else records a point that only this computer has.
          const isGranted: boolean = isOwnPoint(incident.identifier) || (await claimIncident(incidentIdentifiersOf(incident, incident.identifier)));
          if (!isGranted || !currentSessionKey) continue;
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

  // Marked "Visto", or removed by the operator who added it: what is being recorded ends there.
  useEffect(() => {
    activeReference.current
      .filter((active: ActiveRecording) => isRemoved(active.incident) || incidents.some((incident: TrackedEvent) => isSeen(incident) && isSameIncident(incident, active.incident)))
      .forEach((active: ActiveRecording) => void finish(active, Date.now()));
  }, [incidents, activeRecordings, finish, isRemoved]);

  // The report that says that a bus passed takes up to a minute, so where the map draws it counts too.
  const arrivingSignature: string = activeRecordings
    .filter(({ approach }: ActiveRecording) => {
      const position: BusPosition | undefined = busPositions.find((bus: BusPosition) => bus.identifier === approach.bus.identifier);
      if (!position || !approach.path.length) return true;
      const distance: number | null = measureDistance(approach.path, position, approach.pointDistance - approach.distanceLeft);
      return distance === null || distance <= approach.pointDistance + BEHIND_METERS;
    })
    .map(({ approach }: ActiveRecording) => approach.bus.identifier)
    .join("|");
  const arrivingBusIdentifiers: string[] = useMemo(() => (arrivingSignature ? arrivingSignature.split("|") : []), [arrivingSignature]);

  // Closing the page or leaving the map loses what was being recorded.
  useEffect(() => () => activeReference.current.forEach((active: ActiveRecording) => {
    active.cancelTimer();
    void active.pass.stop(0);
  }), []);

  const openRecording = useCallback(async (recording: IncidentRecording): Promise<RecordingContents> => {
    const contents: RecordingContents | null = await readRecordingContents(recording.identifier);
    if (!contents) throw new Error("ya se borró");
    return contents;
  }, []);

  return useMemo(() => {
    const recordingsOf = (incident: TrackedEvent): IncidentRecording[] => ownRecordings.filter((recording: IncidentRecording) => isRecordingOf(recording, incident)).slice(0, MAXIMUM_RECORDINGS_PER_INCIDENT);
    return {
      recordingsOf,
      countIncoming: (incident: TrackedEvent) => {
        const missingCount: number = sharedRecordings.filter((recording: SharedRecording) => canArrive(recording, ownRecordings) && isRecordingOf(recording, incident)).length;
        return Math.min(missingCount, MAXIMUM_RECORDINGS_PER_INCIDENT - recordingsOf(incident).length);
      },
      recordingBusOf: (incident: TrackedEvent) => String(activeRecordings.find((active: ActiveRecording) => isSameIncident(active.incident, incident))?.approach.bus.busNumber ?? ""),
      isRecording: activeRecordings.length > 0,
      arrivingBusIdentifiers,
      openRecording,
    };
  }, [ownRecordings, sharedRecordings, activeRecordings, arrivingBusIdentifiers, openRecording]);
}
