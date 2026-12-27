// One live camera of a bus. src/components/BusCamerasDrawer.tsx shows up to six of these.
// src/busCameras/busVideoPlayer.ts plays the video and src/busCameras/usePictureZoom.ts zooms in on it; this component
// draws both, with the buttons, and decides when to open a video again.
//
// With "Mantener los videos abiertos" (`keepsOpen`) a video plays until the operator closes it, and one that is cut
// opens again by itself, also with the page out of view, because it is being recorded. Without it, each video stops
// after three minutes, as in the platform's own page, because the bus sends it over its mobile connection.
//
// Whatever plays is recorded on this computer (src/busCameras/cameraRecorder.ts), the last hour of it. "Video" saves it
// as a file, and src/App.tsx deletes it when the operator closes the camera.

import { useEffect, useRef, useState, type ReactElement } from "react";
import { BusVideoPlayer, INITIAL_VIDEO_VIEW, type VideoView } from "../busCameras/busVideoPlayer";
import { CameraRecorder, PIECE_MILLISECONDS } from "../busCameras/cameraRecorder";
import type { RecordingFile } from "../busCameras/recordingFile";
import { cameraKeyOf, countPieces } from "../busCameras/recordingStore";
import { usePictureZoom } from "../busCameras/usePictureZoom";
import { buildFileName, copyVideoFrame, downloadVideoFrame, saveFile, type CameraPicture } from "../busCameras/videoSnapshot";
import { recordDiagnostic } from "../diagnosticLog";
import { Icon } from "../icons";

// How long to wait before opening a cut video again: longer after every failure in a row, so a bus without signal is
// not asked all the time.
const REOPEN_DELAYS_MILLISECONDS: number[] = [1000, 5000, 15000, 30000, 60000];
// Near the incident, and for a while after passing it, the video is asked for again without the longer waits.
const REOPEN_NEAR_POINT_MILLISECONDS: number = 1000;
const NEAR_POINT_LASTS_MILLISECONDS: number = 60000;
// How often a bus on its way to the point has the age of its connection checked.
const RENEWAL_CHECK_MILLISECONDS: number = 5000;
const RECORDED_TIME_REFRESH_MILLISECONDS: number = 10000;

// "40 s", "12 min"
function formatRecordedTime(milliseconds: number): string {
  return milliseconds < 60000 ? `${Math.round(milliseconds / 1000)} s` : `${Math.floor(milliseconds / 60000)} min`;
}

interface BusCameraVideoProps {
  sessionKey: string;
  busIdentifier: string;
  // "COETC-0022"
  title: string;
  // Whether the bus is about to reach the selected incident.
  isNearPoint: boolean;
  // Whether it is a little before that.
  isArriving: boolean;
  // Whether it is the bus marked on the map.
  isChosen: boolean;
  channelCount: number;
  // Every increase asks for the video; it does nothing while the video is already open. 0: not asked for yet.
  playRequest: number;
  // Whether to play without a time limit and open again by itself.
  keepsOpen: boolean;
  // Null when the bus has no position: the locate button is hidden.
  onLocate: (() => void) | null;
  onClose: () => void;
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

  // Read by an open video, so changing the option or getting near the point does not restart it.
  const keepsOpenReference = useRef<boolean>(props.keepsOpen);
  keepsOpenReference.current = props.keepsOpen;
  const lastNearPointAtReference = useRef<number>(0);
  const isNearPointReference = useRef<boolean>(props.isNearPoint);
  if (isNearPointReference.current && !props.isNearPoint) lastNearPointAtReference.current = Date.now();
  isNearPointReference.current = props.isNearPoint;
  // The position of the bus is an estimate, so the bus may still be at the point when the map says that it passed.
  const isAroundPoint = (): boolean => isNearPointReference.current || Date.now() - lastNearPointAtReference.current < NEAR_POINT_LASTS_MILLISECONDS;

  // One player per camera; another channel is another player.
  const wasAskedForReference = useRef<boolean>(false);
  useEffect(() => {
    const [firstVideo, secondVideo, pictureCanvas] = [firstVideoReference.current, secondVideoReference.current, pictureCanvasReference.current];
    if (!firstVideo || !secondVideo || !pictureCanvas) return;
    const recorder: CameraRecorder = new CameraRecorder(busIdentifier, channel);
    recorderReference.current = recorder;
    const player: BusVideoPlayer = new BusVideoPlayer({
      sessionKey, busIdentifier, channel, pictureCanvas, recorder,
      videoElements: [firstVideo, secondVideo],
      keepsOpen: () => keepsOpenReference.current,
      isNearPoint: isAroundPoint,
      onChange: setView,
    });
    playerReference.current = player;
    setView(INITIAL_VIDEO_VIEW);
    resetZoom();
    if (wasAskedForReference.current) player.open();
    return () => {
      player.destroy();
      playerReference.current = null;
    };
  }, [sessionKey, busIdentifier, channel, resetZoom]);

  const openVideo = (): void => {
    wasAskedForReference.current = true;
    playerReference.current?.open();
  };
  // A click on the bus on the map: the first one opens the video and later ones do nothing while it is open.
  const handledRequestReference = useRef<number>(0);
  useEffect(() => {
    if (props.playRequest > handledRequestReference.current) openVideo();
    handledRequestReference.current = props.playRequest;
  });

  const isDown: boolean = videoState === "stopped" || videoState === "finished" || videoState === "failed";
  useEffect(() => {
    if (!props.keepsOpen || !isDown) return;
    const failuresInARow: number = playerReference.current?.failuresInARow ?? 0;
    const usualDelay: number = REOPEN_DELAYS_MILLISECONDS[Math.max(0, Math.min(failuresInARow, REOPEN_DELAYS_MILLISECONDS.length) - 1)];
    const delay: number = videoState !== "failed" ? 0 : isAroundPoint() ? REOPEN_NEAR_POINT_MILLISECONDS : usualDelay;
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
  }, [props.keepsOpen, isDown, videoState, props.isNearPoint]);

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

  const [isSavingVideo, setIsSavingVideo] = useState<boolean>(false);
  const saveVideo = async (): Promise<void> => {
    setIsSavingVideo(true);
    setPictureNotice("");
    try {
      recorderReference.current?.flush();
      const shownVideo: HTMLVideoElement | null = view.shownSlot === 0 ? firstVideoReference.current : secondVideoReference.current;
      const { buildRecordingFiles } = await import("../busCameras/recordingFile");
      const files: RecordingFile[] = await buildRecordingFiles(cameraKeyOf(busIdentifier, channel), { width: shownVideo?.videoWidth || 640, height: shownVideo?.videoHeight || 360 });
      files.forEach((file: RecordingFile) => saveFile(file.video, buildFileName(props.title, channel, file.startedAt, "mp4")));
      setPictureNotice(files.length ? "Video guardado en Descargas" : "Todavía no hay video grabado");
    } catch (error) {
      recordDiagnostic(`guardar el video de ${busIdentifier}: ${String(error)}`);
      setPictureNotice("No se pudo guardar el video");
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

  // Copies the picture on screen, and with `shouldDownload` also saves it as a file (src/busCameras/videoSnapshot.ts).
  const takePicture = async (shouldDownload: boolean): Promise<void> => {
    const shownVideo: HTMLVideoElement | null = view.shownSlot === 0 ? firstVideoReference.current : secondVideoReference.current;
    const source: HTMLVideoElement | HTMLCanvasElement | null = view.keptPictureAt === null ? shownVideo : pictureCanvasReference.current;
    if (!source) return;
    const cameraPicture: CameraPicture = { source, takenAt: view.keptPictureAt ?? Date.now() };
    setPictureNotice("");
    try {
      const isCopied: boolean = shouldDownload ? await downloadVideoFrame(cameraPicture, props.title, channel) : await copyVideoFrame(cameraPicture);
      setPictureNotice(shouldDownload ? (isCopied ? "Descargada y copiada" : "Descargada, sin copiar") : isCopied ? "Copiada" : "No se pudo copiar");
    } catch {
      setPictureNotice("No se pudo tomar la imagen");
    }
  };

  const hasPicture: boolean = videoState === "playing" || view.keptPictureAt !== null;
  const stateMessage: string =
    videoState === "loading" || (props.keepsOpen && isDown && videoState !== "failed") ? "Conectando con el bus…"
    : videoState === "finished" ? "Pausado para no gastar datos del bus"
    : videoState === "failed" ? (props.keepsOpen ? `${view.failureMessage}. Se vuelve a abrir solo.` : view.failureMessage)
    : "";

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
        {/* A narrow camera shows only the icons (theme.css), so each button keeps its title. */}
        <div className="bus-video-actions">
          <button className="bus-video-button" onClick={() => void takePicture(false)} disabled={!hasPicture} title="Copiar imagen" aria-label={`Copiar la imagen de ${props.title}`}>
            <Icon name="copy" size={18} />
            <span>Copiar</span>
          </button>
          <button className="bus-video-button" onClick={() => void takePicture(true)} disabled={!hasPicture} title="Descargar y copiar imagen" aria-label={`Descargar la imagen de ${props.title}`}>
            <Icon name="download" size={18} />
            <span>Descargar</span>
          </button>
          <button className="bus-video-button" onClick={() => void saveVideo()} disabled={isSavingVideo || recordedMilliseconds === 0} title="Guardar el video grabado (la última hora). Se borra al cerrar la cámara." aria-label={`Guardar el video de ${props.title}`}>
            <Icon name="video" size={18} />
            <span>{isSavingVideo ? "Guardando" : "Video"}</span>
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
        {pictureNotice && <div className="bus-video-notice" role="status">{pictureNotice}</div>}
        {/* The last picture stays in view while the video comes back, with a note so nobody takes it for live. */}
        {videoState !== "playing" && (
          <div className={hasPicture ? "bus-video-paused" : "bus-video-message"} role="status">
            {hasPicture && props.keepsOpen ? "Imagen detenida, reconectando…" : stateMessage}
            {/* With `keepsOpen` the video opens by itself, so there is nothing to press. */}
            {isDown && !props.keepsOpen && <button className="button primary" onClick={openVideo}>Abrir video</button>}
          </div>
        )}
      </div>
    </figure>
  );
}
