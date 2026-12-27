// Records the camera of one bus while it passes by an incident, without showing it anywhere. When that camera is already
// open it takes its video (src/busCameras/openCameraPieces.ts); otherwise, or if it is closed, it downloads its own.
// src/busCameras/useIncidentRecordings.ts starts one of these when a bus is about to arrive and stops it after the bus
// passed. The video stays in memory until then: it is a few minutes long.

import { recordDiagnostic } from "../diagnosticLog";
import { startBackgroundTimer, waitInBackground } from "../backgroundTimer";
import { requestLiveVideoUrl } from "./busCameraApi";
import { CameraRecorder, type RecordedConnection } from "./cameraRecorder";
import { isCameraReceiving, watchPieces } from "./openCameraPieces";
import type { RecordingFile } from "./recordingFile";
import { cameraKeyOf, type RecordingPiece } from "./recordingStore";

// The camera that looks ahead, the first one the drawer opens too.
const RECORDED_CHANNEL: number = 1;
// Only the end is kept: a bus held in traffic takes long to arrive, and what matters is when it passes. It also keeps
// the file small enough to be sent to other computers (apps-script/Recordings.gs).
const KEPT_MILLISECONDS: number = 3 * 60000;
const RECONNECTION_DELAY_MILLISECONDS: number = 2000;
// An open connection that sends nothing for this long is frozen.
const LONGEST_SILENCE_MILLISECONDS: number = 10000;
const SHORTEST_RECORDING_MILLISECONDS: number = 5000;

// The camera whose video is recorded, by its name in src/busCameras/recordingStore.ts.
export function passCameraKeyOf(busIdentifier: string): string {
  return cameraKeyOf(busIdentifier, RECORDED_CHANNEL);
}

export class PassRecording {
  private pieces: RecordingPiece[] = [];
  private readonly recorder: CameraRecorder;
  private abortController: AbortController = new AbortController();
  private isStopped: boolean = false;
  private readonly stopWatching: () => void;

  constructor(private readonly sessionKey: string, private readonly busIdentifier: string) {
    const keep = (piece: RecordingPiece): void => {
      this.pieces = [...this.pieces.filter((kept: RecordingPiece) => piece.startedAt - kept.startedAt < KEPT_MILLISECONDS), piece];
    };
    this.recorder = new CameraRecorder(passCameraKeyOf(busIdentifier), async (piece: RecordingPiece) => keep(piece));
    this.stopWatching = watchPieces(passCameraKeyOf(busIdentifier), (piece: RecordingPiece) => {
      keep(piece);
      // The operator opened this camera: one download is enough.
      this.abortController.abort();
    });
    void this.download();
  }

  // Whether it takes one of the connections that the browser allows.
  get usesOwnConnection(): boolean {
    return !isCameraReceiving(passCameraKeyOf(this.busIdentifier));
  }

  // Ends the recording, keeping what was recorded until `endAt`. Resolves to null when there is nothing worth keeping,
  // such as a bus without signal.
  async stop(endAt: number): Promise<RecordingFile | null> {
    this.isStopped = true;
    this.abortController.abort();
    this.stopWatching();
    this.recorder.close();
    const pieces: RecordingPiece[] = this.pieces.filter((piece: RecordingPiece) => piece.startedAt <= endAt).sort((first: RecordingPiece, second: RecordingPiece) => first.startedAt - second.startedAt);
    this.pieces = [];
    if (!pieces.length) return null;
    const { buildRecordingFiles } = await import("./recordingFile");
    const files: RecordingFile[] = await buildRecordingFiles(async (after: number) => pieces.filter((piece: RecordingPiece) => piece.startedAt > after));
    const [longest]: RecordingFile[] = files.sort((first: RecordingFile, second: RecordingFile) => second.durationMilliseconds - first.durationMilliseconds);
    return longest && longest.durationMilliseconds >= SHORTEST_RECORDING_MILLISECONDS ? longest : null;
  }

  // One connection after another until it is stopped, because the signal of a bus comes and goes.
  private async download(): Promise<void> {
    while (!this.isStopped) {
      try {
        if (this.usesOwnConnection) await this.downloadOnce();
      } catch (error) {
        if (!this.isStopped && this.usesOwnConnection) recordDiagnostic(`grabación automática de ${this.busIdentifier}: ${String(error)}`);
      }
      if (!this.isStopped) await waitInBackground(RECONNECTION_DELAY_MILLISECONDS);
    }
  }

  private async downloadOnce(): Promise<void> {
    const abortController: AbortController = new AbortController();
    this.abortController = abortController;
    const videoUrl: string = await requestLiveVideoUrl(this.sessionKey, this.busIdentifier, RECORDED_CHANNEL);
    if (this.isStopped) return;
    const connection: RecordedConnection = this.recorder.openConnection();
    connection.use();
    let cancelSilenceTimer: () => void = startBackgroundTimer(() => abortController.abort(), LONGEST_SILENCE_MILLISECONDS);
    try {
      const response: Response = await fetch(videoUrl, { signal: abortController.signal, cache: "no-store", referrerPolicy: "no-referrer-when-downgrade" });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done || this.isStopped) return;
        connection.receive(value);
        cancelSilenceTimer();
        cancelSilenceTimer = startBackgroundTimer(() => abortController.abort(), LONGEST_SILENCE_MILLISECONDS);
      }
    } finally {
      cancelSilenceTimer();
      abortController.abort();
    }
  }
}
