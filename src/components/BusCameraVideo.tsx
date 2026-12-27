// One live camera of a bus. src/components/BusCamerasDrawer.tsx shows up to six of these.
// It asks the server for the video's address (src/busCameras/busCameraApi.ts) and plays it with mpegts.js, because
// browsers cannot play FLV by themselves. The player library loads with the first video, not with the map.
//
// With "Mantener los videos abiertos" (`keepsOpen`) a video plays until the operator closes it, and one that is cut
// opens again by itself. Without it, each video stops after PLAY_SECONDS, as in the platform's own page, because the
// bus sends it over its mobile connection. In both cases it stops while nobody looks at the page.

import { useEffect, useRef, useState, type ReactElement } from "react";
import type Mpegts from "mpegts.js";
import { BusCameraRefusedError, requestLiveVideoUrl } from "../busCameras/busCameraApi";
import { copyVideoFrame, downloadVideoFrame } from "../busCameras/videoSnapshot";
import { recordDiagnostic } from "../diagnosticLog";
import { Icon } from "../icons";

const PLAY_SECONDS: number = 180;
// How long to wait for the first picture before saying the bus sends no video.
const FIRST_PICTURE_TIMEOUT_MILLISECONDS: number = 25000;

// Playing without a new picture for this long counts as cut: the connection may stay open with nothing coming.
const FROZEN_MILLISECONDS: number = 20000;
const WATCH_MILLISECONDS: number = 5000;
// A picture further behind than this jumps to the present; smaller delays are recovered by playing a little faster.
const LONGEST_DELAY_SECONDS: number = 15;
// How long to wait before opening a cut video again: longer after every failure in a row, so a bus without signal is
// not asked all the time.
const REOPEN_DELAYS_MILLISECONDS: number[] = [2000, 5000, 15000, 30000, 60000];
// Near the incident a cut is noticed sooner, and the video is asked for again without the longer waits.
const FROZEN_NEAR_POINT_MILLISECONDS: number = 8000;
const REOPEN_NEAR_POINT_MILLISECONDS: number = 1000;

// "stopped": in the drawer from before, and not opened yet.
type VideoState = "stopped" | "loading" | "playing" | "finished" | "failed";

interface BusCameraVideoProps {
  sessionKey: string;
  busIdentifier: string;
  // "COETC-0022"
  title: string;
  // Whether the bus is about to reach the selected incident.
  isNearPoint: boolean;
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
  const videoReference = useRef<HTMLVideoElement | null>(null);
  const [channel, setChannel] = useState<number>(1);
  // Raised to open the video, the first time or after it finished or failed. With 0 there is no connection.
  const [attemptNumber, setAttemptNumber] = useState<number>(props.playRequest > 0 ? 1 : 0);
  const [videoState, setVideoState] = useState<VideoState>(props.playRequest > 0 ? "loading" : "stopped");
  const [failureMessage, setFailureMessage] = useState<string>("");

  const openVideo = (): void => {
    if (videoState !== "loading" && videoState !== "playing") setAttemptNumber((previous: number) => previous + 1);
  };
  // A click on the same bus on the map.
  const handledRequestReference = useRef<number>(props.playRequest);
  useEffect(() => {
    if (props.playRequest > handledRequestReference.current) openVideo();
    handledRequestReference.current = props.playRequest;
  });

  // Read by the timers of an open video, so changing the option does not restart it.
  const keepsOpenReference = useRef<boolean>(props.keepsOpen);
  keepsOpenReference.current = props.keepsOpen;
  const isNearPointReference = useRef<boolean>(props.isNearPoint);
  isNearPointReference.current = props.isNearPoint;
  const failuresInARowReference = useRef<number>(0);
  const isDown: boolean = videoState === "stopped" || videoState === "finished" || videoState === "failed";
  useEffect(() => {
    if (!props.keepsOpen || !isDown) return;
    const usualDelay: number = REOPEN_DELAYS_MILLISECONDS[Math.min(failuresInARowReference.current, REOPEN_DELAYS_MILLISECONDS.length) - 1];
    const delay: number = videoState !== "failed" ? 0 : props.isNearPoint ? REOPEN_NEAR_POINT_MILLISECONDS : usualDelay;
    let timer: number = 0;
    // With the page hidden it waits until somebody looks again.
    const reopen = (): void => {
      if (!document.hidden) setAttemptNumber((previous: number) => previous + 1);
    };
    const handleVisibilityChange = (): void => {
      window.clearTimeout(timer);
      reopen();
    };
    timer = window.setTimeout(reopen, delay);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [props.keepsOpen, isDown, videoState, props.isNearPoint]);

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
    let hasPlayed: boolean = false;
    let lastPlayedPosition: number = 0;
    let lastAdvancedAt: number = Date.now();

    const stop = (): void => {
      isStopped = true;
      window.clearTimeout(firstPictureTimer);
      window.clearTimeout(finishTimer);
      window.clearInterval(watchTimer);
      videoElement.removeEventListener("playing", handlePlaying);
      player?.destroy();
      player = null;
    };
    const fail = (message: string): void => {
      if (isStopped) return;
      recordDiagnostic(`video de ${busIdentifier}, cámara ${channel}: ${message}`);
      stop();
      failuresInARowReference.current++;
      setFailureMessage(message);
      setVideoState("failed");
    };
    const handlePlaying = (): void => {
      window.clearTimeout(firstPictureTimer);
      // The event repeats after every pause of the network; the log only needs the first.
      if (!hasPlayed) recordDiagnostic(`video de ${busIdentifier}, cámara ${channel}: reproduciendo ${videoElement.videoWidth}x${videoElement.videoHeight}`);
      hasPlayed = true;
      setVideoState("playing");
    };
    const firstPictureTimer: number = window.setTimeout(() => fail("El bus no está enviando video"), FIRST_PICTURE_TIMEOUT_MILLISECONDS);
    let finishTimer: number = 0;
    // The time limit. A video that is kept open passes it while the page is in view.
    const finishWhenDue = (): void => {
      finishTimer = window.setTimeout(() => {
        if (keepsOpenReference.current && !document.hidden) {
          finishWhenDue();
          return;
        }
        stop();
        setVideoState("finished");
      }, PLAY_SECONDS * 1000);
    };
    finishWhenDue();
    const watchTimer: number = window.setInterval(() => {
      // A hidden page may pause the video by itself, which is not a cut.
      if (!hasPlayed || document.hidden) {
        lastAdvancedAt = Date.now();
        return;
      }
      if (videoElement.currentTime !== lastPlayedPosition) {
        lastPlayedPosition = videoElement.currentTime;
        lastAdvancedAt = Date.now();
        // Only a video that keeps playing clears the failures; one that opens and is cut at once does not.
        failuresInARowReference.current = 0;
      } else if (Date.now() - lastAdvancedAt >= (isNearPointReference.current ? FROZEN_NEAR_POINT_MILLISECONDS : FROZEN_MILLISECONDS)) {
        fail("El video se congeló");
        return;
      }
      const { buffered } = videoElement;
      const newestPosition: number = buffered.length ? buffered.end(buffered.length - 1) : 0;
      if (newestPosition - videoElement.currentTime > LONGEST_DELAY_SECONDS) videoElement.currentTime = newestPosition - 1;
    }, WATCH_MILLISECONDS);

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
          // Plays a little faster when the picture falls behind. Skipping ahead instead made it stutter.
          { enableStashBuffer: false, liveSync: true, liveSyncMaxLatency: 4, liveSyncTargetLatency: 2, liveSyncPlaybackRate: 1.2, autoCleanupSourceBuffer: true },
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
    <figure className={`bus-video ${props.isChosen ? "is-chosen" : ""}`}>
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
        {/* A narrow camera shows only the icons (theme.css), so each button keeps its title. */}
        <div className="bus-video-actions">
          <button className="bus-video-button" onClick={() => void takePicture(false)} disabled={videoState !== "playing"} title="Copiar imagen" aria-label={`Copiar la imagen de ${props.title}`}>
            <Icon name="copy" size={18} />
            <span>Copiar</span>
          </button>
          <button className="bus-video-button" onClick={() => void takePicture(true)} disabled={videoState !== "playing"} title="Descargar y copiar imagen" aria-label={`Descargar la imagen de ${props.title}`}>
            <Icon name="download" size={18} />
            <span>Descargar</span>
          </button>
          {props.onLocate && (
            <button className="bus-video-button" onClick={props.onLocate} title="Ver en el mapa" aria-label={`Ver ${props.title} en el mapa`}>
              <Icon name="locate-fixed" size={18} />
              <span>Ubicar</span>
            </button>
          )}
          <button className="bus-video-button" onClick={() => void videoReference.current?.requestFullscreen()} title="Pantalla completa" aria-label={`${props.title} en pantalla completa`}>
            <Icon name="maximize" size={18} />
            <span>Agrandar</span>
          </button>
          <button className="bus-video-button" onClick={props.onClose} title="Cerrar cámara" aria-label={`Cerrar la cámara de ${props.title}`}>
            <Icon name="x" size={18} />
            <span>Cerrar</span>
          </button>
        </div>
      </figcaption>
      <div className="bus-video-screen">
        <video ref={videoReference} muted playsInline />
        {props.isNearPoint && <div className="bus-video-near" role="status">Cerca del punto</div>}
        {pictureNotice && <div className="bus-video-notice" role="status">{pictureNotice}</div>}
        {videoState !== "playing" && (
          <div className="bus-video-message" role="status">
            {(videoState === "loading" || (props.keepsOpen && isDown && videoState !== "failed")) && "Conectando con el bus…"}
            {videoState === "finished" && !props.keepsOpen && "Pausado para no gastar datos del bus"}
            {videoState === "failed" && (props.keepsOpen ? `${failureMessage}. Se vuelve a abrir solo.` : failureMessage)}
            {/* With `keepsOpen` the video opens by itself, so there is nothing to press. */}
            {isDown && !props.keepsOpen && <button className="button primary" onClick={openVideo}>Abrir video</button>}
          </div>
        )}
      </div>
    </figure>
  );
}
