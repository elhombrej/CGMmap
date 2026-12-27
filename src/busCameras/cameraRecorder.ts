// Records a bus camera. It is given every byte that is downloaded and hands the video over in short pieces, without
// compressing it again. The recording goes on through cuts and renewed connections.
//   - An open camera: src/busCameras/busVideoPlayer.ts gives the bytes, and the pieces go to
//     src/busCameras/recordingStore.ts, also after a reload of the page, until the operator closes the camera.
//   - A bus that passes by an incident: src/busCameras/passRecording.ts does both.

import { recordDiagnostic } from "../diagnosticLog";
import { FlvVideoReader, type VideoFrame } from "./flvVideoFrames";
import type { RecordingPiece } from "./recordingStore";

export const PIECE_MILLISECONDS: number = 5000;
// A stream whose clock jumps further than this from the computer's is matched with it again.
const LONGEST_CLOCK_DIFFERENCE_MILLISECONDS: number = 15000;
const SHORTEST_FRAME_MILLISECONDS: number = 30;

// One download of the camera. Two may be open at a time while the player renews its connection, and only the one in
// use is recorded.
export interface RecordedConnection {
  receive: (bytes: Uint8Array) => void;
  // Records this one from now on, in place of the one before.
  use: () => void;
  // When the last video arrived; 0 before the first.
  lastFrameAt: () => number;
}

export class CameraRecorder {
  private readonly camera: string;
  private current: RecordedConnection | null = null;
  private frames: VideoFrame[] = [];
  private frameTimes: number[] = [];
  private lastFrameTime: number = 0;
  // From the clock of the stream to the computer's; null when they must be matched again.
  private clockDifference: number | null = null;
  private hasFailed: boolean = false;

  // `camera` names the recording (cameraKeyOf in src/busCameras/recordingStore.ts), and `savePiece` keeps each piece.
  constructor(camera: string, private readonly savePiece: (piece: RecordingPiece) => Promise<void>) {
    this.camera = camera;
  }

  openConnection(): RecordedConnection {
    // The frames since the last complete picture, which is where a video can start.
    let latestFrames: VideoFrame[] = [];
    let lastFrameAt: number = 0;
    const reader: FlvVideoReader = new FlvVideoReader((frame: VideoFrame) => {
      lastFrameAt = Date.now();
      if (this.current === connection) {
        this.add(frame);
        return;
      }
      if (frame.isKey) latestFrames = [];
      if (frame.isKey || latestFrames.length) latestFrames.push(frame);
    });
    const connection: RecordedConnection = {
      receive: (bytes: Uint8Array) => reader.push(bytes),
      use: () => {
        if (this.current === connection) return;
        this.current = connection;
        this.clockDifference = null;
        latestFrames.forEach((frame: VideoFrame) => this.add(frame));
        latestFrames = [];
      },
      lastFrameAt: () => lastFrameAt,
    };
    return connection;
  }

  // Saves what is still in memory.
  flush(): void {
    if (!this.frames.length) return;
    const frames: VideoFrame[] = this.frames;
    const frameTimes: number[] = this.frameTimes;
    this.frames = [];
    this.frameTimes = [];
    const data: Uint8Array = new Uint8Array(frames.reduce((total: number, frame: VideoFrame) => total + frame.data.length, 0));
    let position: number = 0;
    for (const frame of frames) {
      data.set(frame.data, position);
      position += frame.data.length;
    }
    const piece: RecordingPiece = {
      camera: this.camera, startedAt: frameTimes[0], codec: frames[0].codec, description: frames[0].description.slice(), data,
      frames: frames.map((frame: VideoFrame, index: number) => ({ isKey: frame.isKey, decodedAt: frameTimes[index], shownDelay: frame.shownDelay, length: frame.data.length })),
    };
    this.savePiece(piece).then(
      () => { this.hasFailed = false; },
      (error: unknown) => {
        // Said once: with the disk full every piece fails.
        if (!this.hasFailed) recordDiagnostic(`grabación de ${this.camera}: ${String(error)}`);
        this.hasFailed = true;
      },
    );
  }

  close(): void {
    this.flush();
    this.current = null;
  }

  private add(frame: VideoFrame): void {
    const now: number = Date.now();
    let time: number = frame.decodedAt + (this.clockDifference ?? 0);
    if (this.clockDifference === null || time <= this.lastFrameTime || Math.abs(time - now) > LONGEST_CLOCK_DIFFERENCE_MILLISECONDS) {
      time = Math.max(now, this.lastFrameTime + SHORTEST_FRAME_MILLISECONDS);
      this.clockDifference = time - frame.decodedAt;
    }
    // A piece has only one description of the video.
    const previous: VideoFrame | undefined = this.frames[0];
    if (previous && (previous.codec !== frame.codec || previous.description !== frame.description || time - this.frameTimes[0] >= PIECE_MILLISECONDS)) this.flush();
    this.lastFrameTime = time;
    this.frames.push(frame);
    this.frameTimes.push(time);
  }
}
