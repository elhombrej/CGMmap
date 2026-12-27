// One live camera of a bus. src/components/BusCamerasDrawer.tsx shows up to six of these.
// It asks the server for the video's address (src/busCameras/busCameraApi.ts) and plays it with mpegts.js, because
// browsers cannot play FLV by themselves. The player library loads with the first video, not with the map.
//
// The bus sends the video over its mobile connection, so each video stops by itself after PLAY_SECONDS (the
// platform's own page does the same) and the operator can continue it.

import { useEffect, useRef, useState, type ReactElement } from "react";
import type Mpegts from "mpegts.js";
import { BusCameraRefusedError, requestLiveVideoUrl } from "../busCameras/busCameraApi";
import { copyVideoFrame, downloadVideoFrame } from "../busCameras/videoSnapshot";
import { recordDiagnostic } from "../diagnosticLog";
import { Icon } from "../icons";

const PLAY_SECONDS: number = 180;
// How long to wait for the first picture before saying the bus sends no video.
const FIRST_PICTURE_TIMEOUT_MILLISECONDS: number = 25000;

// "stopped": in the drawer from before, and not opened yet.
type VideoState = "stopped" | "loading" | "playing" | "finished" | "failed";

interface BusCameraVideoProps {
  sessionKey: string;
  busIdentifier: string;
  // "COETC-0022"
  title: string;
  channelCount: number;
  // Every increase asks for the video; it does nothing while the video is already open. 0: not asked for yet.
  playRequest: number;
  // Null when the bus has no position: the locate button is hidden.
  onLocate: (() => void) | null;
  onClose: () => void;
}

export function BusCameraVideo(props: BusCameraVideoProps): ReactElement {
  const { sessionKey, busIdentifier } = props;
  const videoReference = useRef<HTMLVideoElement | null>(null);
  const [channel, setChannel] = useState<number>(1);
  // Raised to open the video, the first time or after it finished or failed. With 0 there is no connection.
  const [attemptNumber, setAttemptNumber] = useState<number>(props.playRequest > 0 ? 1 : 0);
  const [videoState, setVideoState] = useState<VideoState>(props.playRequest > 0 ? "loading" : "stopped");
  const [failureMessage, setFailureMessage] = useState<string>("");

  const openVideo = (): void => {
    if (videoState !== "loading" && videoState !== "playing") setAttemptNumber((previous: number) => previous + 1);
  };
  // "Abrir todos los videos", or a click on the same bus on the map.
  const handledRequestReference = useRef<number>(props.playRequest);
  useEffect(() => {
    if (props.playRequest > handledRequestReference.current) openVideo();
    handledRequestReference.current = props.playRequest;
  });

  // What the last picture button did ("Copiada"), shown over the video for a moment.
  const [pictureNotice, setPictureNotice] = useState<string>("");
  useEffect(() => {
    if (!pictureNotice) return;
    const timer: number = window.setTimeout(() => setPictureNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [pictureNotice]);

  // Copies the picture on screen, and with `shouldDownload` also saves it as a file (src/busCameras/videoSnapshot.ts).
  const takePicture = async (shouldDownload: boolean): Promise<void> => {
    const videoElement: HTMLVideoElement | null = videoReference.current;
    if (!videoElement?.videoWidth) return;
    setPictureNotice("");
    try {
      const isCopied: boolean = shouldDownload ? await downloadVideoFrame(videoElement, props.title, channel) : await copyVideoFrame(videoElement);
      setPictureNotice(shouldDownload ? (isCopied ? "Descargada y copiada" : "Descargada, sin copiar") : isCopied ? "Copiada" : "No se pudo copiar");
    } catch {
      setPictureNotice("No se pudo tomar la imagen");
    }
  };

  // Opens the video, and closes the connection on every way out: another channel, time over, failure or closing.
  useEffect(() => {
    const videoElement: HTMLVideoElement | null = videoReference.current;
    if (!videoElement || attemptNumber === 0) return;
    let isStopped: boolean = false;
    let player: Mpegts.Player | null = null;

    const stop = (): void => {
      isStopped = true;
      window.clearTimeout(firstPictureTimer);
      window.clearTimeout(finishTimer);
      videoElement.removeEventListener("playing", handlePlaying);
      player?.destroy();
      player = null;
    };
    const fail = (message: string): void => {
      if (isStopped) return;
      recordDiagnostic(`video de ${busIdentifier}, cámara ${channel}: ${message}`);
      stop();
      setFailureMessage(message);
      setVideoState("failed");
    };
    const handlePlaying = (): void => {
      window.clearTimeout(firstPictureTimer);
      recordDiagnostic(`video de ${busIdentifier}, cámara ${channel}: reproduciendo ${videoElement.videoWidth}x${videoElement.videoHeight}`);
      setVideoState("playing");
    };
    const firstPictureTimer: number = window.setTimeout(() => fail("El bus no está enviando video"), FIRST_PICTURE_TIMEOUT_MILLISECONDS);
    const finishTimer: number = window.setTimeout(() => {
      stop();
      setVideoState("finished");
    }, PLAY_SECONDS * 1000);

    const open = async (): Promise<void> => {
      try {
        const [{ default: mpegts }, videoUrl] = await Promise.all([import("mpegts.js"), requestLiveVideoUrl(sessionKey, busIdentifier, channel)]);
        if (isStopped) return;
        if (!mpegts.isSupported()) {
          fail("Este navegador no puede reproducir el video");
          return;
        }
        // Its messages go to the dev site's log instead of filling the browser's console.
        mpegts.LoggingControl.enableAll = false;
        player = mpegts.createPlayer(
          { type: "flv", isLive: true, hasAudio: false, url: videoUrl },
          // Skips ahead when the picture falls behind, so the video stays live.
          { enableStashBuffer: false, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 4, liveBufferLatencyMinRemain: 1, autoCleanupSourceBuffer: true },
        );
        player.on(mpegts.Events.ERROR, (errorType: string, errorDetail: string) => {
          recordDiagnostic(`video de ${busIdentifier}: ${errorType} ${errorDetail}`);
          fail("Se cortó el video");
        });
        player.on(mpegts.Events.LOADING_COMPLETE, () => fail("El bus dejó de enviar video"));
        player.attachMediaElement(videoElement);
        player.load();
        // A rejected play() is not a failure by itself; the timer above decides when no picture arrives.
        void Promise.resolve(player.play()).catch(() => undefined);
      } catch (error) {
        fail(error instanceof BusCameraRefusedError ? `La cámara no está disponible (código ${error.code})` : error instanceof Error ? error.message : String(error));
      }
    };

    videoElement.addEventListener("playing", handlePlaying);
    setVideoState("loading");
    void open();
    return stop;
  }, [sessionKey, busIdentifier, channel, attemptNumber]);

  return (
    <figure className="bus-video">
      <figcaption className="bus-video-bar">
        {/* The number first ("0022 COETC"): in a narrow drawer the end of the text is cut. */}
        <span className="grow" title={props.title}>{props.title.split("-").reverse().join(" ")}</span>
        {props.channelCount > 1 && (
          <select className="bus-video-channel" value={channel} onChange={(changeEvent) => setChannel(Number(changeEvent.target.value))} title="Elegir cámara" aria-label={`Cámara de ${props.title}`}>
            {Array.from({ length: props.channelCount }, (_unused: unknown, position: number) => position + 1).map((channelNumber: number) => (
              <option key={channelNumber} value={channelNumber}>{channelNumber}</option>
            ))}
          </select>
        )}
        <button className="bus-video-button" onClick={() => void takePicture(false)} disabled={videoState !== "playing"} title="Copiar imagen" aria-label={`Copiar la imagen de ${props.title}`}>
          <Icon name="copy" size={15} />
        </button>
        <button className="bus-video-button" onClick={() => void takePicture(true)} disabled={videoState !== "playing"} title="Descargar y copiar imagen" aria-label={`Descargar la imagen de ${props.title}`}>
          <Icon name="download" size={15} />
        </button>
        {props.onLocate && (
          <button className="bus-video-button" onClick={props.onLocate} title="Ver en el mapa" aria-label={`Ver ${props.title} en el mapa`}>
            <Icon name="locate-fixed" size={15} />
          </button>
        )}
        <button className="bus-video-button" onClick={() => void videoReference.current?.requestFullscreen()} title="Pantalla completa" aria-label={`${props.title} en pantalla completa`}>
          <Icon name="maximize" size={15} />
        </button>
        <button className="bus-video-button" onClick={props.onClose} title="Cerrar cámara" aria-label={`Cerrar la cámara de ${props.title}`}>
          <Icon name="x" size={16} />
        </button>
      </figcaption>
      <div className="bus-video-screen">
        <video ref={videoReference} muted playsInline />
        {pictureNotice && <div className="bus-video-notice" role="status">{pictureNotice}</div>}
        {videoState !== "playing" && (
          <div className="bus-video-message" role="status">
            {videoState === "loading" && "Conectando con el bus…"}
            {videoState === "finished" && "Pausado para no gastar datos del bus"}
            {videoState === "failed" && failureMessage}
            {videoState !== "loading" && <button className="button primary" onClick={openVideo}>Abrir video</button>}
          </div>
        )}
      </div>
    </figure>
  );
}
