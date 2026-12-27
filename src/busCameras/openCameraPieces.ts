// Lets the automatic recording of an incident use the video of a camera that is already open, instead of asking the bus
// for the same video twice. src/components/BusCameraVideo.tsx passes every piece it records here, and
// src/busCameras/passRecording.ts takes the ones of its bus.

import type { RecordingPiece } from "./recordingStore";

type PieceWatcher = (piece: RecordingPiece) => void;

// An open camera gives a piece every five seconds; without one for this long, it is closed or cut.
const LONGEST_GAP_MILLISECONDS: number = 12000;

const watchersByCamera: Map<string, Set<PieceWatcher>> = new Map();
const lastPieceAtByCamera: Map<string, number> = new Map();

export function publishPiece(piece: RecordingPiece): void {
  lastPieceAtByCamera.set(piece.camera, Date.now());
  watchersByCamera.get(piece.camera)?.forEach((watcher: PieceWatcher) => watcher(piece));
}

// The camera was closed: whoever records it needs its own download now.
export function forgetCamera(camera: string): void {
  lastPieceAtByCamera.delete(camera);
}

// Returns how to stop.
export function watchPieces(camera: string, watcher: PieceWatcher): () => void {
  const watchers: Set<PieceWatcher> = watchersByCamera.get(camera) ?? new Set();
  watchersByCamera.set(camera, watchers.add(watcher));
  return () => watchers.delete(watcher);
}

// Whether that camera is open and its video is arriving.
export function isCameraReceiving(camera: string): boolean {
  return Date.now() - (lastPieceAtByCamera.get(camera) ?? 0) < LONGEST_GAP_MILLISECONDS;
}
