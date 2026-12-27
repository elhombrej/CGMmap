// "Grabaciones" in the detail of an accident or a stopped vehicle: what the buses that passed by recorded, by
// themselves, on this computer or on another one. Each video can be watched here, with the bus on the map in green
// (src/components/RecordingPlayer.tsx), and downloaded. src/busCameras/useIncidentRecordings.ts records and brings them.

import { useState, type ReactElement } from "react";
import type L from "leaflet";
import type { TrackedEvent } from "../../shared/types";
import type { RecordingContents } from "../busCameras/incidentRecordingStore";
import type { IncidentRecordings as IncidentRecordingsData, ListedRecording } from "../busCameras/useIncidentRecordings";
import { buildFileName, saveFile } from "../busCameras/videoSnapshot";
import { formatClockTime } from "../format";
import { Icon } from "../icons";
import { RecordingPlayer } from "./RecordingPlayer";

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

export function IncidentRecordings({ incident, recordings, map, isOpen, onChangeOpen }: IncidentRecordingsProps): ReactElement {
  const [watched, setWatched] = useState<{ identifier: string; contents: RecordingContents } | null>(null);
  // The recording that is on its way from the disk or from another computer.
  const [loadingIdentifier, setLoadingIdentifier] = useState<string>("");
  const [problem, setProblem] = useState<string>("");
  const listed: ListedRecording[] = recordings.recordingsOf(incident);
  const recordingBus: string = recordings.recordingBusOf(incident);

  const open = async (recording: ListedRecording, use: (contents: RecordingContents) => void): Promise<void> => {
    setProblem("");
    setLoadingIdentifier(recording.identifier);
    try {
      use(await recordings.openRecording(recording));
    } catch (error) {
      setProblem(`No se pudo traer la grabación: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoadingIdentifier("");
    }
  };
  const toggleWatched = (recording: ListedRecording): void => {
    if (watched?.identifier === recording.identifier) setWatched(null);
    else void open(recording, (contents: RecordingContents) => setWatched({ identifier: recording.identifier, contents }));
  };
  const download = (recording: ListedRecording): void =>
    void open(recording, ({ video }: RecordingContents) => saveFile(video, buildFileName(recording.busLabel, 1, recording.startedAt, "mp4")));

  const describePlace = (recording: ListedRecording): string => {
    if (loadingIdentifier === recording.identifier && !recording.isHere) return "Trayendo de otra computadora, puede tardar un minuto…";
    if (recording.isHere) return "";
    return recording.isAvailable ? "En otra computadora" : "En otra computadora, que ahora no tiene el mapa abierto";
  };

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
          {!recordingBus && !listed.length && <p className="small muted incident-recordings-note">Se graba automáticamente cuando un bus con cámara pasa por el punto. Hasta 3 videos, que se borran a las 12 horas.</p>}
          {problem && <p className="small status-line is-error" role="alert">{problem}</p>}
          {listed.map((recording: ListedRecording) => {
            const isWatched: boolean = watched?.identifier === recording.identifier;
            const isLoading: boolean = loadingIdentifier === recording.identifier;
            const place: string = describePlace(recording);
            return (
              <div key={recording.identifier} className="incident-recording">
                <div className="incident-recording-row">
                  <span className="grow" title={`${recording.busLabel} ${recording.route}`}>
                    <strong>{formatClockTime(recording.startedAt)}</strong> · {formatDuration(recording.durationMilliseconds)}
                    <span className="small muted incident-recording-bus">{recording.busLabel} {recording.route}</span>
                  </span>
                  <button type="button" className="incident-recording-button" disabled={isLoading || !recording.isAvailable} aria-pressed={isWatched} onClick={() => toggleWatched(recording)}>
                    <Icon name={isWatched ? "x" : "history"} size={16} />
                    {isLoading ? "Abriendo…" : isWatched ? "Cerrar" : "Ver"}
                  </button>
                  <button type="button" className="incident-recording-button" disabled={isLoading || !recording.isAvailable} onClick={() => download(recording)}>
                    <Icon name="download" size={16} />
                    Descargar
                  </button>
                </div>
                {place && <p className="small muted incident-recordings-note">{place}</p>}
                {isWatched && watched && (
                  <>
                    <RecordingPlayer video={watched.contents.video} track={watched.contents.track} busLabel={recording.busLabel} map={map} />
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
