// "Grabaciones" in the detail of an accident or a stopped vehicle: what the buses that passed by recorded, by
// themselves. Every video in the list is in this computer, also the ones that another one recorded. Each video can be
// watched here, with the bus on the map in green (src/components/RecordingPlayer.tsx), and downloaded, and the picture on
// screen can be copied. src/busCameras/useIncidentRecordings.ts records and shares them.

import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import type L from "leaflet";
import type { TrackedEvent } from "../../shared/types";
import type { IncidentRecording, RecordingContents } from "../busCameras/incidentRecordingStore";
import type { IncidentRecordings as IncidentRecordingsData } from "../busCameras/useIncidentRecordings";
import { buildFileName, copyVideoFrame, saveFile } from "../busCameras/videoSnapshot";
import { formatClockTime } from "../format";
import { Icon } from "../icons";
import { RecordingPlayer } from "./RecordingPlayer";

// How long the button says "Copiada".
const COPY_NOTICE_MILLISECONDS: number = 2000;

interface IncidentRecordingsProps {
  incident: TrackedEvent;
  recordings: IncidentRecordingsData;
  map: L.Map | null;
  isOpen: boolean;
  onChangeOpen: (isOpen: boolean) => void;
}

// "45 s", "2 min 5 s"
function formatDuration(milliseconds: number): string {
  const seconds: number = Math.round(milliseconds / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

// Copies the picture that the video shows at that moment, whole and in its own size, however small it is seen here.
function CopyPictureButton({ videoReference }: { videoReference: RefObject<HTMLVideoElement | null> }): ReactElement {
  const [notice, setNotice] = useState<string>("");
  useEffect(() => {
    if (!notice) return;
    const timer: number = window.setTimeout(() => setNotice(""), COPY_NOTICE_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const copyPicture = async (): Promise<void> => {
    if (!videoReference.current) return;
    try {
      setNotice((await copyVideoFrame(videoReference.current)) ? "Copiada" : "No se pudo copiar");
    } catch {
      setNotice("No se pudo copiar");
    }
  };
  return (
    <button type="button" className="incident-recording-button" onClick={() => void copyPicture()} title="Copiar la imagen que se ve en el video">
      <Icon name={notice === "Copiada" ? "check" : "copy"} size={16} />
      <span role="status">{notice || "Copiar"}</span>
    </button>
  );
}

export function IncidentRecordings({ incident, recordings, map, isOpen, onChangeOpen }: IncidentRecordingsProps): ReactElement {
  const [watched, setWatched] = useState<{ identifier: string; contents: RecordingContents } | null>(null);
  // The recording that is being read from the disk.
  const [loadingIdentifier, setLoadingIdentifier] = useState<string>("");
  const [problem, setProblem] = useState<string>("");
  const listed: IncidentRecording[] = recordings.recordingsOf(incident);
  const incomingCount: number = recordings.countIncoming(incident);
  const recordingBus: string = recordings.recordingBusOf(incident);

  const open = async (recording: IncidentRecording, use: (contents: RecordingContents) => void): Promise<void> => {
    setProblem("");
    setLoadingIdentifier(recording.identifier);
    try {
      use(await recordings.openRecording(recording));
    } catch (error) {
      setProblem(`No se pudo abrir la grabación: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoadingIdentifier("");
    }
  };
  // The video that is open, for "Copiar".
  const videoReference = useRef<HTMLVideoElement | null>(null);
  const toggleWatched = (recording: IncidentRecording): void => {
    if (watched?.identifier === recording.identifier) setWatched(null);
    else void open(recording, (contents: RecordingContents) => setWatched({ identifier: recording.identifier, contents }));
  };
  const download = (recording: IncidentRecording): void =>
    void open(recording, ({ video }: RecordingContents) => saveFile(video, buildFileName(recording.busLabel, 1, recording.startedAt, "mp4")));

  return (
    <section className="incident-recordings" aria-label="Grabaciones">
      <button type="button" className="incident-recordings-title" aria-expanded={isOpen} onClick={() => onChangeOpen(!isOpen)}>
        <Icon name={isOpen ? "chevron-down" : "chevron-right"} size={16} />
        <span className="grow">Grabaciones · {listed.length}</span>
        {recordingBus && <span className="incident-recordings-live">Grabando</span>}
      </button>
      {isOpen && (
        <>
          {recordingBus && <p className="small muted incident-recordings-note">Se está grabando desde {recordingBus}. Aparece acá cuando el bus pasa el punto.</p>}
          {!recordingBus && !incomingCount && !listed.length && <p className="small muted incident-recordings-note">Se graba automáticamente cuando un bus con cámara pasa por el punto. Hasta 3 videos, que se borran a las 12 horas.</p>}
          {incomingCount > 0 && <p className="small muted incident-recordings-note" role="status">{incomingCount === 1 ? "Está llegando un video" : `Están llegando ${incomingCount} videos`}…</p>}
          {problem && <p className="small status-line is-error" role="alert">{problem}</p>}
          {listed.map((recording: IncidentRecording) => {
            const isWatched: boolean = watched?.identifier === recording.identifier;
            const isLoading: boolean = loadingIdentifier === recording.identifier;
            return (
              <div key={recording.identifier} className="incident-recording">
                <div className="incident-recording-row">
                  <span className="grow" title={`${recording.busLabel} ${recording.route}`}>
                    <strong>{formatClockTime(recording.startedAt)}</strong> · {formatDuration(recording.durationMilliseconds)}
                    <span className="small muted incident-recording-bus">{recording.busLabel} {recording.route}</span>
                  </span>
                  {/* Only icons where they are enough, so the time of the video fits in one line. */}
                  {isWatched && <CopyPictureButton videoReference={videoReference} />}
                  <button type="button" className="incident-recording-button" disabled={isLoading} aria-pressed={isWatched} onClick={() => toggleWatched(recording)} title={isWatched ? "Cerrar el video" : "Ver el video"} aria-label={isWatched ? "Cerrar el video" : "Ver el video"}>
                    <Icon name={isWatched ? "x" : "history"} size={16} />
                    {isLoading ? "Abriendo…" : isWatched ? null : "Ver"}
                  </button>
                  <button type="button" className="incident-recording-button" disabled={isLoading} onClick={() => download(recording)} title="Descargar el video" aria-label="Descargar el video">
                    <Icon name="download" size={16} />
                  </button>
                </div>
                {isWatched && watched && (
                  <>
                    <RecordingPlayer video={watched.contents.video} track={watched.contents.track} busLabel={recording.busLabel} map={map} videoReference={videoReference} />
                    <p className="small muted incident-recordings-note">
                      {watched.contents.track.length ? "En verde en el mapa, dónde estaba el bus en ese momento (aproximado)." : "No se sabe dónde estaba el bus en este video."}
                    </p>
                  </>
                )}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
