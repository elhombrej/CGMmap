// Turns the recording of a bus camera (src/busCameras/cameraRecorder.ts) into MP4 files, which Windows plays without
// installing anything. The video is copied as the camera sent it. Loaded only when a file is needed, because the
// library that writes them (mediabunny) is large: by src/components/BusCameraVideo.tsx, for an open camera, and by
// src/busCameras/passRecording.ts, for a bus that passed by an incident.

import { BufferTarget, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from "mediabunny";
import type { RecordingPiece } from "./recordingStore";

// While the bus was cut there is no video. The file does not stand still for longer than this; the camera's own clock,
// in the picture, shows the jump.
const LONGEST_STILL_MILLISECONDS: number = 1000;
const USUAL_FRAME_MILLISECONDS: number = 66;

// A moment of a video, in milliseconds from its start, and the time of the clock then.
export interface ClockMark {
  position: number;
  at: number;
}

export interface RecordingFile {
  video: Blob;
  startedAt: number;
  durationMilliseconds: number;
  // Where the time of the video and the clock meet: at its start, around every cut that was shortened, and at its end.
  clockMarks: ClockMark[];
}

// Gives the next pieces of a recording, oldest first, from the ones that started after a moment; none at the end.
export type PieceReader = (after: number) => Promise<RecordingPiece[]>;

interface PictureSize {
  width: number;
  height: number;
}

interface FileInProgress {
  output: Output<Mp4OutputFormat, BufferTarget>;
  source: EncodedVideoPacketSource;
  firstPiece: RecordingPiece;
  size: PictureSize;
  startedAt: number;
  // Where the next frame goes, in milliseconds from the start of the file.
  position: number;
  lastDecodedAt: number;
  clockMarks: ClockMark[];
}

function toHexadecimal(byte: number): string {
  return byte.toString(16).padStart(2, "0");
}

// The name of the exact kind of video ("avc1.4d401e"), which the file carries. It is written in the description.
function codecNameOf({ codec, description }: RecordingPiece): string {
  if (codec === "avc") return `avc1.${[...description.subarray(1, 4)].map(toHexadecimal).join("")}`;
  const profileSpace: string = ["", "A", "B", "C"][description[1] >> 6];
  // The 32 compatibility flags go in the opposite order.
  let compatibility: number = 0;
  for (let bit: number = 0; bit < 32; bit++) {
    if (description[2 + (bit >> 3)] & (0x80 >> (bit & 7))) compatibility += 2 ** bit;
  }
  const constraints: number[] = [...description.subarray(6, 12)];
  while (constraints.length && constraints[constraints.length - 1] === 0) constraints.pop();
  return [`hvc1.${profileSpace}${description[1] & 0x1f}`, compatibility.toString(16), `${description[1] & 0x20 ? "H" : "L"}${description[12]}`, ...constraints.map((byte: number) => byte.toString(16))].join(".");
}

function isSameVideo(first: RecordingPiece, second: RecordingPiece): boolean {
  return first.codec === second.codec && first.description.length === second.description.length && first.description.every((byte: number, index: number) => byte === second.description[index]);
}

// The size of the picture, found by opening one complete picture. The file carries it, and the video does not say it
// in plain sight. A browser that cannot open it gets the size these cameras have.
async function measurePicture(piece: RecordingPiece, picture: Uint8Array): Promise<PictureSize> {
  const usualSize: PictureSize = { width: 640, height: 360 };
  if (!("VideoDecoder" in window)) return usualSize;
  return new Promise<PictureSize>((resolve) => {
    const decoder: VideoDecoder = new VideoDecoder({
      output: (frame: VideoFrame) => {
        resolve({ width: frame.displayWidth, height: frame.displayHeight });
        frame.close();
      },
      error: () => resolve(usualSize),
    });
    try {
      decoder.configure({ codec: codecNameOf(piece), description: piece.description });
      decoder.decode(new EncodedVideoChunk({ type: "key", timestamp: 0, data: picture }));
      decoder.flush().then(() => decoder.close(), () => undefined).finally(() => resolve(usualSize));
    } catch {
      resolve(usualSize);
    }
  });
}

// Normally one file; another one starts where the camera changed the kind of video it sends.
export async function buildRecordingFiles(readNextPieces: PieceReader): Promise<RecordingFile[]> {
  const files: RecordingFile[] = [];
  let file: FileInProgress | null = null;
  const finish = async (): Promise<void> => {
    if (!file) return;
    await file.output.finalize();
    file.clockMarks.push({ position: file.position, at: file.lastDecodedAt });
    files.push({ video: new Blob([file.output.target.buffer!], { type: "video/mp4" }), startedAt: file.startedAt, durationMilliseconds: file.position + USUAL_FRAME_MILLISECONDS, clockMarks: file.clockMarks });
    file = null;
  };

  let lastStartedAt: number = 0;
  for (;;) {
    const pieces: RecordingPiece[] = await readNextPieces(lastStartedAt);
    if (!pieces.length) break;
    lastStartedAt = pieces[pieces.length - 1].startedAt;
    for (const piece of pieces) {
      if (file && !isSameVideo((file as FileInProgress).firstPiece, piece)) await finish();
      let dataPosition: number = 0;
      for (const frame of piece.frames) {
        const data: Uint8Array = piece.data.subarray(dataPosition, dataPosition + frame.length);
        dataPosition += frame.length;
        if (!file) {
          // A video can only start at a complete picture.
          if (!frame.isKey) continue;
          const source: EncodedVideoPacketSource = new EncodedVideoPacketSource(piece.codec);
          const output: Output<Mp4OutputFormat, BufferTarget> = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new BufferTarget() });
          output.addVideoTrack(source);
          await output.start();
          file = { output, source, firstPiece: piece, size: await measurePicture(piece, data), startedAt: frame.decodedAt, position: 0, lastDecodedAt: frame.decodedAt, clockMarks: [{ position: 0, at: frame.decodedAt }] };
        }
        const progress: FileInProgress = file;
        const sinceLast: number = frame.decodedAt - progress.lastDecodedAt;
        // The same video recorded twice, by another tab of the map.
        if (sinceLast < 0) continue;
        const isShortened: boolean = sinceLast > LONGEST_STILL_MILLISECONDS;
        if (isShortened) progress.clockMarks.push({ position: progress.position, at: progress.lastDecodedAt });
        progress.position += Math.min(sinceLast, LONGEST_STILL_MILLISECONDS);
        if (isShortened) progress.clockMarks.push({ position: progress.position, at: frame.decodedAt });
        progress.lastDecodedAt = frame.decodedAt;
        const packet: EncodedPacket = new EncodedPacket(data, frame.isKey ? "key" : "delta", Math.max(0, progress.position + frame.shownDelay) / 1000, USUAL_FRAME_MILLISECONDS / 1000);
        await progress.source.add(packet, {
          decoderConfig: { codec: codecNameOf(progress.firstPiece), codedWidth: progress.size.width, codedHeight: progress.size.height, description: progress.firstPiece.description },
        });
      }
    }
  }
  await finish();
  return files;
}
