// One live camera of a bus. src/components/BusCamerasDrawer.tsx shows up to six of these.
// src/busCameras/busVideoPlayer.ts plays the video and src/busCameras/usePictureZoom.ts zooms in on it; this component
// draws both, with the buttons, and decides when to open a video again.
//
// A video plays until the operator closes it, and one that is cut opens again by itself, also with the page out of
// view, because it is being recorded.
//
// Whatever plays is recorded on this computer (src/busCameras/cameraRecorder.ts), the last hour of it. "Ver grabación"
// plays it over the live picture, which goes on underneath and keeps being recorded, "Descargar grabación" saves it as a
// file, and src/App.tsx deletes it when the operator closes the camera.

import { useEffect, useRef, useState, type ReactElement } from "react";
import type L from "leaflet";
import { BusVideoPlayer, INITIAL_VIDEO_VIEW, type VideoView } from "../busCameras/busVideoPlayer";
import { CameraRecorder, PIECE_MILLISECONDS } from "../busCameras/cameraRecorder";
import { forgetCamera, publishPiece } from "../busCameras/openCameraPieces";
import type { RecordingFile } from "../busCameras/recordingFile";
import { cameraKeyOf, countPieces, readPieces, savePiece, type RecordingPiece } from "../busCameras/recordingStore";
import { usePictureZoom } from "../busCameras/usePictureZoom";
import { buildFileName, copyVideoFrame, saveFile } from "../busCameras/videoSnapshot";
import { buildVideoTrack, pathOf, reportsOf, type TrackPoint } from "../busCameras/videoTrack";
import { recordDiagnostic } from "../diagnosticLog";
import { formatClockTime } from "../format";
import { Icon } from "../icons";
import { RecordingPlayer } from "./RecordingPlayer";

// How long to wait before opening a cut video again: longer after every failure in a row, so a bus without signal is
// not asked all the time.
const REOPEN_DELAYS_MILLISECONDS: number[] = [1000, 5000, 15000, 30000, 60000];
// Near the incident, and for a while after passing it, the video is asked for again without the longer waits.
const REOPEN_NEAR_POINT_MILLISECONDS: number = 1000;
const NEAR_POINT_LASTS_MILLISECONDS: number = 60000;
// How often a bus on its way to the point has the age of its connection checked.
const RENEWAL_CHECK_MILLISECONDS: number = 5000;
const RECORDED_TIME_REFRESH_MILLISECONDS: number = 10000;
const PIECES_PER_READING: number = 24;
// "Ver grabación" starts this long before the present; the bar goes back to the beginning.
const PLAYBACK_START_SECONDS: number = 60;

// "40 s", "12 min"
function formatRecordedTime(milliseconds: number): string {
  return milliseconds < 60000 ? `${Math.round(milliseconds / 1000)} s` : `${Math.floor(milliseconds / 60000)} min`;
}

interface BusCameraVideoProps {
  sessionKey: string;
  busIdentifier: string;
  // "COETC-0022"
  title: string;
  // Whether the bus is about to reach the selected point, or any accident or stopped vehicle.
  isNearPoint: boolean;
  // Whether it is a little before that.
  isArriving: boolean;
  // Whether it is the bus marked on the map.
  isChosen: boolean;
  channelCount: number;
  // Every increase asks for a cut video again without waiting; it does nothing while the video is open.
  playRequest: number;
  // Null when the bus has no position: the locate button is hidden.
  onLocate: (() => void) | null;
  onClose: () => void;
  // Where a recording shows its bus.
  map: L.Map | null;
}

// The recording being watched, as it was when it was asked for.
interface Playback {
  file: RecordingFile;
  track: TrackPoint[];
}

export function BusCameraVideo(props: BusCameraVideoProps): ReactElement {
  const { sessionKey, busIdentifier } = props;
  const figureReference = useRef<HTMLElement | null>(null);
  const screenReference = useRef<HTMLDivElement | null>(null);
  const firstVideoReference = useRef<HTMLVideoElement | null>(null);
  const secondVideoReference = useRef<HTMLVideoElement | null>(null);
  const pictureCanvasReference = useRef<HTMLCanvasElement | null>(null);
  const playerReference = useRef<BusVideoPlayer | null>(null);
  const recorderReference = useRef<CameraRecorder | null>(null);
  const [channel, setChannel] = useState<number>(1);
  const [view, setView] = useState<VideoView>(INITIAL_VIDEO_VIEW);
  const videoState: VideoView["state"] = view.state;
  const { zoom, pictureStyle, selectionStyle, resetZoom, pointerHandlers } = usePictureZoom(screenReference);

  // Read by an open video, so getting near the point does not restart it.
  const lastNearPointAtReference = useRef<number>(0);
  const isNearPointReference = useRef<boolean>(props.isNearPoint);
  if (isNearPointReference.current && !props.isNearPoint) lastNearPointAtReference.current = Date.now();
  isNearPointReference.current = props.isNearPoint;
  // The position of the bus is an estimate, so the bus may still be at the point when the map says that it passed.
  const isAroundPoint = (): boolean => isNearPointReference.current || Date.now() - lastNearPointAtReference.current < NEAR_POINT_LASTS_MILLISECONDS;

  // One player per camera; another channel is another player.
  useEffect(() => {
    const [firstVideo, secondVideo, pictureCanvas] = [firstVideoReference.current, secondVideoReference.current, pictureCanvasReference.current];
    if (!firstVideo || !secondVideo || !pictureCanvas) return;
    const recorder: CameraRecorder = new CameraRecorder(cameraKeyOf(busIdentifier, channel), (piece: RecordingPiece) => {
      publishPiece(piece);
      return savePiece(piece);
    });
    recorderReference.current = recorder;
    const player: BusVideoPlayer = new BusVideoPlayer({
      sessionKey, busIdentifier, channel, pictureCanvas, recorder,
      videoElements: [firstVideo, secondVideo],
      isNearPoint: isAroundPoint,
      onChange: setView,
    });
    playerReference.current = player;
    setView(INITIAL_VIDEO_VIEW);
    resetZoom();
    player.open();
    return () => {
      player.destroy();
      forgetCamera(cameraKeyOf(busIdentifier, channel));
      playerReference.current = null;
    };
  }, [sessionKey, busIdentifier, channel, resetZoom]);

  // A click on the bus on the map.
  const openVideo = (): void => playerReference.current?.open();
  const handledRequestReference = useRef<number>(0);
  useEffect(() => {
    if (props.playRequest > handledRequestReference.current) openVideo();
    handledRequestReference.current = props.playRequest;
  });

  useEffect(() => {
    if (videoState !== "failed") return;
    const failuresInARow: number = playerReference.current?.failuresInARow ?? 0;
    const usualDelay: number = REOPEN_DELAYS_MILLISECONDS[Math.max(0, Math.min(failuresInARow, REOPEN_DELAYS_MILLISECONDS.length) - 1)];
    const delay: number = isAroundPoint() ? REOPEN_NEAR_POINT_MILLISECONDS : usualDelay;
    const timer: number = window.setTimeout(openVideo, delay);
    // Somebody looks at the page again: no need to wait more.
    const handleVisibilityChange = (): void => {
      if (!document.hidden) openVideo();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [videoState, props.isNearPoint]);

  // On the way to the point an old connection is replaced behind the picture, so a recent one gets there.
  useEffect(() => {
    if (!props.isArriving) return;
    const renew = (): void => playerReference.current?.renewIfOld();
    renew();
    const timer: number = window.setInterval(renew, RENEWAL_CHECK_MILLISECONDS);
    return () => window.clearInterval(timer);
  }, [props.isArriving]);

  // How much of this camera is recorded, also from before a reload of the page.
  const [recordedMilliseconds, setRecordedMilliseconds] = useState<number>(0);
  useEffect(() => {
    let isCancelled: boolean = false;
    const refresh = (): void => {
      countPieces(cameraKeyOf(busIdentifier, channel)).then(
        (count: number) => { if (!isCancelled) setRecordedMilliseconds(count * PIECE_MILLISECONDS); },
        () => undefined,
      );
    };
    setRecordedMilliseconds(0);
    refresh();
    const timer: number = window.setInterval(refresh, RECORDED_TIME_REFRESH_MILLISECONDS);
    // The last seconds are still in memory when the page is left.
    const saveLastSeconds = (): void => recorderReference.current?.flush();
    window.addEventListener("pagehide", saveLastSeconds);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("pagehide", saveLastSeconds);
    };
  }, [busIdentifier, channel]);

  // What is recorded until now, as video files. The recording goes on.
  const buildFiles = async (): Promise<RecordingFile[]> => {
    recorderReference.current?.flush();
    const { buildRecordingFiles } = await import("../busCameras/recordingFile");
    return buildRecordingFiles((after: number) => readPieces(cameraKeyOf(busIdentifier, channel), after, PIECES_PER_READING));
  };

  const playbackVideoReference = useRef<HTMLVideoElement | null>(null);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const [isPreparingPlayback, setIsPreparingPlayback] = useState<boolean>(false);
  // Another camera of the bus has another recording.
  useEffect(() => setPlayback(null), [busIdentifier, channel]);
  const watchRecording = async (): Promise<void> => {
    if (playback) {
      setPlayback(null);
      return;
    }
    setIsPreparingPlayback(true);
    setPictureNotice("");
    try {
      const file: RecordingFile | undefined = (await buildFiles()).pop();
      if (file) setPlayback({ file, track: buildVideoTrack(reportsOf(busIdentifier), pathOf(busIdentifier), file.clockMarks) });
      else setPictureNotice("Todavía no hay grabación");
    } catch (error) {
      recordDiagnostic(`ver la grabación de ${busIdentifier}: ${String(error)}`);
      setPictureNotice("No se pudo abrir la grabación");
    } finally {
      setIsPreparingPlayback(false);
    }
  };

  const [isSavingVideo, setIsSavingVideo] = useState<boolean>(false);
  const saveVideo = async (): Promise<void> => {
    setIsSavingVideo(true);
    setPictureNotice("");
    try {
      const files: RecordingFile[] = await buildFiles();
      files.forEach((file: RecordingFile) => saveFile(file.video, buildFileName(props.title, channel, file.startedAt, "mp4")));
      setPictureNotice(files.length ? "Grabación guardada en Descargas" : "Todavía no hay grabación");
    } catch (error) {
      recordDiagnostic(`guardar el video de ${busIdentifier}: ${String(error)}`);
      setPictureNotice("No se pudo guardar la grabación");
    } finally {
      setIsSavingVideo(false);
    }
  };

  // The whole camera, buttons included, fills the screen.
  const [isFullScreen, setIsFullScreen] = useState<boolean>(false);
  useEffect(() => {
    const handleFullScreenChange = (): void => setIsFullScreen(document.fullscreenElement !== null && document.fullscreenElement === figureReference.current);
    document.addEventListener("fullscreenchange", handleFullScreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullScreenChange);
  }, []);

  // What the last picture button did ("Copiada"), shown over the video for a moment.
  const [pictureNotice, setPictureNotice] = useState<string>("");
  useEffect(() => {
    if (!pictureNotice) return;
    const timer: number = window.setTimeout(() => setPictureNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [pictureNotice]);

  // Copies the picture on screen (src/busCameras/videoSnapshot.ts).
  const copyPicture = async (): Promise<void> => {
    const shownVideo: HTMLVideoElement | null = view.shownSlot === 0 ? firstVideoReference.current : secondVideoReference.current;
    const livePicture: HTMLVideoElement | HTMLCanvasElement | null = view.keptPictureAt === null ? shownVideo : pictureCanvasReference.current;
    const source: HTMLVideoElement | HTMLCanvasElement | null = playback ? playbackVideoReference.current : livePicture;
    if (!source) return;
    setPictureNotice("");
    try {
      setPictureNotice((await copyVideoFrame(source)) ? "Copiada" : "No se pudo copiar");
    } catch {
      setPictureNotice("No se pudo tomar la imagen");
    }
  };

  const hasPicture: boolean = videoState === "playing" || view.keptPictureAt !== null;
  const stateMessage: string = videoState === "failed" ? `${view.failureMessage}. Se vuelve a abrir solo.` : "Conectando con el bus…";

  return (
    <figure ref={figureReference} className={`bus-video ${props.isChosen ? "is-chosen" : ""}`}>
      <figcaption className="bus-video-bar">
        {/* The number first ("0022 COETC"): in a narrow drawer the end of the text is cut. */}
        <span className="grow" title={props.title}>{props.title.split("-").reverse().join(" ")}</span>
        {recordedMilliseconds > 0 && (
          <span className="bus-video-recorded" title="Grabado en esta computadora: la última hora. Se borra al cerrar la cámara.">
            {formatRecordedTime(recordedMilliseconds)}
          </span>
        )}
        {props.channelCount > 1 && (
          <select className="bus-video-channel" value={channel} onChange={(changeEvent) => setChannel(Number(changeEvent.target.value))} title="Elegir cámara" aria-label={`Cámara de ${props.title}`}>
            {Array.from({ length: props.channelCount }, (_unused: unknown, position: number) => position + 1).map((channelNumber: number) => (
              <option key={channelNumber} value={channelNumber}>{channelNumber}</option>
            ))}
          </select>
        )}
        {/* A narrow camera shows most buttons as icons only (theme.css), so each one keeps its title. */}
        <div className="bus-video-actions">
          <button className="bus-video-button" onClick={() => void copyPicture()} disabled={!hasPicture} title="Copiar imagen" aria-label={`Copiar la imagen de ${props.title}`}>
            <Icon name="copy" size={18} />
            <span>Copiar</span>
          </button>
          <button className="bus-video-button" onClick={() => void watchRecording()} disabled={isPreparingPlayback || (!playback && recordedMilliseconds === 0)} title={playback ? "Volver al vivo" : "Ver lo grabado, sin dejar de grabar"} aria-label={playback ? `Volver al vivo de ${props.title}` : `Ver la grabación de ${props.title}`} aria-pressed={playback !== null}>
            <Icon name={playback ? "radio" : "history"} size={18} />
            <span>{isPreparingPlayback ? "Abriendo…" : playback ? "Volver al vivo" : "Ver grabación"}</span>
          </button>
          <button className="bus-video-button is-download" onClick={() => void saveVideo()} disabled={isSavingVideo || recordedMilliseconds === 0} title="Descargar la grabación (la última hora). Se borra al cerrar la cámara." aria-label={`Descargar la grabación de ${props.title}`}>
            <Icon name="download" size={18} />
            <span>{isSavingVideo ? "Guardando…" : "Descargar grabación"}</span>
          </button>
          {props.onLocate && (
            <button className="bus-video-button" onClick={props.onLocate} title="Ver en el mapa" aria-label={`Ver ${props.title} en el mapa`}>
              <Icon name="locate-fixed" size={18} />
              <span>Ubicar</span>
            </button>
          )}
          <button className="bus-video-button" onClick={() => void (isFullScreen ? document.exitFullscreen() : figureReference.current?.requestFullscreen())} title={isFullScreen ? "Salir de pantalla completa" : "Pantalla completa"} aria-label={`${props.title} en pantalla completa`} aria-pressed={isFullScreen}>
            <Icon name="maximize" size={18} />
            <span>{isFullScreen ? "Achicar" : "Agrandar"}</span>
          </button>
          <button className="bus-video-button" onClick={props.onClose} title="Cerrar cámara" aria-label={`Cerrar la cámara de ${props.title}`}>
            <Icon name="x" size={18} />
            <span>Cerrar</span>
          </button>
        </div>
      </figcaption>
      <div ref={screenReference} className="bus-video-screen" {...pointerHandlers}>
        <div className="bus-video-picture" style={pictureStyle}>
          <video ref={firstVideoReference} className={view.shownSlot === 0 ? "is-shown" : ""} muted playsInline />
          <video ref={secondVideoReference} className={view.shownSlot === 1 ? "is-shown" : ""} muted playsInline />
          <canvas ref={pictureCanvasReference} hidden={view.keptPictureAt === null} />
        </div>
        {selectionStyle && <div className="bus-video-selection" style={selectionStyle} />}
        {props.isNearPoint && <div className="bus-video-near" role="status">Cerca del punto</div>}
        {zoom.scale > 1 && <div className="bus-video-zoom" title="La rueda del mouse vuelve a la imagen completa">{zoom.scale.toFixed(1).replace(".", ",")}x</div>}
        {playback && (
          // Over everything else, with its own controls: the zoom of the live picture does not get these clicks.
          <div className="bus-video-playback" onPointerDown={(pointerEvent) => pointerEvent.stopPropagation()}>
            <RecordingPlayer video={playback.file.video} track={playback.track} busLabel={props.title} map={props.map} startSeconds={Math.max(0, playback.file.durationMilliseconds / 1000 - PLAYBACK_START_SECONDS)} videoReference={playbackVideoReference} />
            <span className="bus-video-playback-label">Grabación de {formatClockTime(playback.file.startedAt)} a {formatClockTime(playback.file.clockMarks[playback.file.clockMarks.length - 1].at)}</span>
          </div>
        )}
        {pictureNotice && <div className="bus-video-notice" role="status">{pictureNotice}</div>}
        {/* The last picture stays in view while the video comes back, with a note so nobody takes it for live. */}
        {videoState !== "playing" && (
          <div className={hasPicture ? "bus-video-paused" : "bus-video-message"} role="status">
            {hasPicture ? "Imagen detenida, reconectando…" : stateMessage}
          </div>
        )}
      </div>
    </figure>
  );
}
