// Plays one bus camera without black screens. It has two video elements, one on top of the other: when the connection
// must be renewed, the new one opens in the hidden element and takes the place of the old one once it has a picture.
// When a video is cut, its last picture stays on screen until the next connection plays.
// src/components/BusCameraVideo.tsx owns one player per camera, draws what `onChange` says and decides when to reopen.

import type Mpegts from "mpegts.js";
import { recordDiagnostic } from "../diagnosticLog";
import { BusCameraRefusedError, requestLiveVideoUrl } from "./busCameraApi";
import type { CameraRecorder, RecordedConnection } from "./cameraRecorder";
import { createVideoStreamLoader } from "./videoStreamLoader";

const PLAY_SECONDS: number = 180;
// How long to wait for the first picture before saying the bus sends no video.
const FIRST_PICTURE_TIMEOUT_MILLISECONDS: number = 25000;
const FIRST_PICTURE_NEAR_POINT_MILLISECONDS: number = 10000;

// Playing without a new picture for this long counts as cut: the connection may stay open with nothing coming.
const FROZEN_MILLISECONDS: number = 20000;
const FROZEN_NEAR_POINT_MILLISECONDS: number = 8000;
// Before that, another connection is tried behind the one that stands still.
const STALLED_MILLISECONDS: number = 8000;
const STALLED_NEAR_POINT_MILLISECONDS: number = 4000;
const WATCH_MILLISECONDS: number = 1000;
// A picture further behind than this jumps to the present; smaller delays are recovered by playing a little faster.
const LONGEST_DELAY_SECONDS: number = 15;

// A younger connection is not worth renewing, and one that could not be renewed is not tried again at once.
const RENEWAL_AGE_MILLISECONDS: number = 60000;
const RENEWAL_RETRY_MILLISECONDS: number = 15000;
// Browsers may not announce the first picture of a hidden video, so the change does not wait longer than this for it.
const LONGEST_PICTURE_WAIT_MILLISECONDS: number = 400;
const CLOSING_DELAY_MILLISECONDS: number = 200;

// "stopped": in the drawer from before, and not opened yet.
export type VideoState = "stopped" | "loading" | "playing" | "finished" | "failed";
export type VideoSlot = 0 | 1;

export interface VideoView {
  state: VideoState;
  failureMessage: string;
  // The element that is seen.
  shownSlot: VideoSlot;
  // When the picture kept from a cut video was taken; null when none is on screen.
  keptPictureAt: number | null;
}

export const INITIAL_VIDEO_VIEW: VideoView = { state: "stopped", failureMessage: "", shownSlot: 0, keptPictureAt: null };

interface PlayerOptions {
  sessionKey: string;
  busIdentifier: string;
  channel: number;
  videoElements: [HTMLVideoElement, HTMLVideoElement];
  // Where the last picture of a cut video is kept.
  pictureCanvas: HTMLCanvasElement;
  // Keeps a copy of everything that arrives.
  recorder: CameraRecorder;
  // Read while playing, so a change does not restart the video.
  keepsOpen: () => boolean;
  isNearPoint: () => boolean;
  onChange: (view: VideoView) => void;
}

interface Connection {
  slot: VideoSlot;
  openedAt: number;
  hasPlayed: boolean;
  recording: RecordedConnection;
  close: () => void;
}

export class BusVideoPlayer {
  // Raised by each failure and cleared by a video that keeps playing; spaces out the attempts to reopen.
  failuresInARow: number = 0;
  private view: VideoView = INITIAL_VIDEO_VIEW;
  private shown: Connection | null = null;
  // The one that opens behind the shown one.
  private next: Connection | null = null;
  private lastRenewalAt: number = 0;
  private finishTimer: number = 0;

  constructor(private readonly options: PlayerOptions) {}

  // Opens the video, or opens it again after it finished or failed.
  open(): void {
    if (this.view.state === "loading" || this.view.state === "playing") return;
    this.change({ state: "loading" });
    this.finishWhenDue();
    this.shown = this.connect(this.view.shownSlot);
  }

  // Opens a new connection behind the one that plays when that one is old. src/components/BusCameraVideo.tsx calls it
  // while the bus gets close to the point, so the connection is recent when it matters.
  renewIfOld(): void {
    if (this.shown && Date.now() - this.shown.openedAt >= RENEWAL_AGE_MILLISECONDS) this.renew("antes del punto");
  }

  destroy(): void {
    this.closeAll();
    this.options.recorder.close();
  }

  private change(change: Partial<VideoView>): void {
    this.view = { ...this.view, ...change };
    this.options.onChange(this.view);
  }

  private record(message: string): void {
    recordDiagnostic(`video de ${this.options.busIdentifier}, cámara ${this.options.channel}: ${message}`);
  }

  private closeAll(): void {
    window.clearTimeout(this.finishTimer);
    this.next?.close();
    this.shown?.close();
    this.next = null;
    this.shown = null;
    this.options.recorder.flush();
  }

  // The time limit. A video that is kept open passes it, also with the page out of view, because it is being recorded.
  private finishWhenDue(): void {
    window.clearTimeout(this.finishTimer);
    this.finishTimer = window.setTimeout(() => {
      if (this.options.keepsOpen()) {
        this.finishWhenDue();
        return;
      }
      this.keepPicture();
      this.closeAll();
      this.change({ state: "finished" });
    }, PLAY_SECONDS * 1000);
  }

  private renew(reason: string): void {
    if (this.next || !this.shown?.hasPlayed || document.hidden || Date.now() - this.lastRenewalAt < RENEWAL_RETRY_MILLISECONDS) return;
    this.lastRenewalAt = Date.now();
    this.record(`renovando la conexión, ${reason}`);
    this.next = this.connect(this.view.shownSlot === 0 ? 1 : 0);
  }

  // Copies what is on screen to the canvas, before closing the video that shows it.
  private keepPicture(): void {
    const videoElement: HTMLVideoElement = this.options.videoElements[this.view.shownSlot];
    if (!this.shown?.hasPlayed || !videoElement.videoWidth) return;
    const { pictureCanvas } = this.options;
    pictureCanvas.width = videoElement.videoWidth;
    pictureCanvas.height = videoElement.videoHeight;
    pictureCanvas.getContext("2d")!.drawImage(videoElement, 0, 0);
    // At once: the video closes before the component draws again, and would leave a black picture in between.
    pictureCanvas.hidden = false;
    this.change({ keptPictureAt: Date.now() });
  }

  private handlePicture(connection: Connection): void {
    if (connection === this.next) {
      // The old one closes when the new one is already on screen.
      const previous: Connection | null = this.shown;
      window.setTimeout(() => previous?.close(), CLOSING_DELAY_MILLISECONDS);
      this.shown = connection;
      this.next = null;
      this.record("conexión renovada");
    }
    const videoElement: HTMLVideoElement = this.options.videoElements[connection.slot];
    this.options.recorder.setSize(videoElement.videoWidth, videoElement.videoHeight);
    connection.recording.use();
    this.change({ state: "playing", shownSlot: connection.slot, keptPictureAt: null });
  }

  private handleFailure(connection: Connection, message: string): void {
    // One that was replaced and is about to close.
    if (connection !== this.shown && connection !== this.next) return;
    this.record(message);
    if (connection === this.next) {
      this.next = null;
      connection.close();
      // The shown one may still be playing; then nobody notices.
      if (this.shown) return;
    } else {
      this.keepPicture();
      connection.close();
      this.shown = null;
      if (this.next) {
        this.change({ state: "loading" });
        return;
      }
    }
    window.clearTimeout(this.finishTimer);
    this.failuresInARow++;
    this.change({ state: "failed", failureMessage: message });
  }

  // Opens the video in one of the elements.
  private connect(slot: VideoSlot): Connection {
    const { sessionKey, busIdentifier, channel, isNearPoint, keepsOpen, recorder } = this.options;
    const videoElement: HTMLVideoElement = this.options.videoElements[slot];
    let isClosed: boolean = false;
    let player: Mpegts.Player | null = null;
    let pictureTimer: number = 0;
    let lastPlayedPosition: number = 0;
    let lastAdvancedAt: number = Date.now();
    const recording: RecordedConnection = recorder.openConnection();

    const connection: Connection = {
      slot,
      openedAt: Date.now(),
      hasPlayed: false,
      recording,
      close: () => {
        isClosed = true;
        window.clearTimeout(firstPictureTimer);
        window.clearTimeout(pictureTimer);
        window.clearInterval(watchTimer);
        videoElement.removeEventListener("playing", handlePlaying);
        player?.destroy();
        player = null;
      },
    };
    const fail = (message: string): void => {
      if (!isClosed) this.handleFailure(connection, message);
    };
    // The "playing" event repeats after every pause of the network; only the first counts.
    const handlePlaying = (): void => {
      if (connection.hasPlayed) return;
      connection.hasPlayed = true;
      window.clearTimeout(firstPictureTimer);
      this.record(`reproduciendo ${videoElement.videoWidth}x${videoElement.videoHeight}`);
      let isShown: boolean = false;
      const show = (): void => {
        if (isClosed || isShown) return;
        isShown = true;
        window.clearTimeout(pictureTimer);
        this.handlePicture(connection);
      };
      pictureTimer = window.setTimeout(show, LONGEST_PICTURE_WAIT_MILLISECONDS);
      videoElement.requestVideoFrameCallback?.(show);
    };
    const handlePictureTimeout = (): void => {
      // With the page out of view the browser may not play what arrives, and it is recorded all the same.
      if (document.hidden && recording.lastFrameAt()) handlePlaying();
      else fail("El bus no está enviando video");
    };
    const firstPictureTimer: number = window.setTimeout(handlePictureTimeout, isNearPoint() ? FIRST_PICTURE_NEAR_POINT_MILLISECONDS : FIRST_PICTURE_TIMEOUT_MILLISECONDS);
    const watchTimer: number = window.setInterval(() => {
      if (!connection.hasPlayed) {
        lastAdvancedAt = Date.now();
        return;
      }
      // A hidden page may pause the video by itself, which is not a cut while more of it arrives.
      if (document.hidden) lastAdvancedAt = keepsOpen() ? Math.max(lastAdvancedAt, recording.lastFrameAt()) : Date.now();
      const stillFor: number = Date.now() - lastAdvancedAt;
      if (!document.hidden && videoElement.currentTime !== lastPlayedPosition) {
        lastPlayedPosition = videoElement.currentTime;
        lastAdvancedAt = Date.now();
        // Only a video that keeps playing clears the failures; one that opens and is cut at once does not.
        if (Date.now() - connection.openedAt > STALLED_MILLISECONDS) this.failuresInARow = 0;
      } else if (stillFor >= (isNearPoint() ? FROZEN_NEAR_POINT_MILLISECONDS : FROZEN_MILLISECONDS)) {
        fail("El video se congeló");
        return;
      } else if (connection === this.shown && stillFor >= (isNearPoint() ? STALLED_NEAR_POINT_MILLISECONDS : STALLED_MILLISECONDS)) {
        this.renew("sin imagen nueva");
      }
      const { buffered } = videoElement;
      const newestPosition: number = buffered.length ? buffered.end(buffered.length - 1) : 0;
      if (newestPosition - videoElement.currentTime > LONGEST_DELAY_SECONDS) videoElement.currentTime = newestPosition - 1;
    }, WATCH_MILLISECONDS);

    const start = async (): Promise<void> => {
      try {
        const [{ default: mpegts }, videoUrl] = await Promise.all([import("mpegts.js"), requestLiveVideoUrl(sessionKey, busIdentifier, channel)]);
        if (isClosed) return;
        if (!mpegts.isSupported()) {
          fail("Este navegador no puede reproducir el video");
          return;
        }
        // Its messages go to the dev site's log instead of filling the browser's console.
        mpegts.LoggingControl.enableAll = false;
        player = mpegts.createPlayer(
          { type: "flv", isLive: true, hasAudio: false, url: videoUrl },
          // Plays a little faster when the picture falls behind. Skipping ahead instead made it stutter.
          { enableStashBuffer: false, liveSync: true, liveSyncMaxLatency: 4, liveSyncTargetLatency: 2, liveSyncPlaybackRate: 1.2, autoCleanupSourceBuffer: true, customLoader: createVideoStreamLoader(mpegts, recording.receive) },
        );
        player.on(mpegts.Events.ERROR, (errorType: string, errorDetail: string) => fail(`Se cortó el video (${errorType} ${errorDetail})`));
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
    void start();
    return connection;
  }
}
