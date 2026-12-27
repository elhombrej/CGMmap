// Pictures of a live bus camera. src/components/BusCameraVideo.tsx calls these from its "Copiar" and "Descargar"
// buttons. Both leave the picture in the clipboard; the second also saves it as a file.

import type { PictureZoom } from "./usePictureZoom";

// The picture to take: the video that plays, or the canvas with the last picture of one that was cut.
export interface CameraPicture {
  source: HTMLVideoElement | HTMLCanvasElement;
  zoom: PictureZoom;
  takenAt: number;
}

// What the operator sees, zoom included, at the camera's own size, as PNG (the only picture format every clipboard
// accepts).
function captureFrame({ source, zoom }: CameraPicture): Promise<Blob> {
  const width: number = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const height: number = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const canvas: HTMLCanvasElement = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(source, zoom.left * width, zoom.top * height, width / zoom.scale, height / zoom.scale, 0, 0, width, height);
  return new Promise((resolve, reject) => canvas.toBlob((picture: Blob | null) => (picture ? resolve(picture) : reject(new Error("imagen vacía"))), "image/png"));
}

// Puts the picture in the clipboard. Must run from a click, which is why it takes the picture still on its way.
async function copyPicture(picture: Promise<Blob>): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": picture })]);
    return true;
  } catch {
    return false;
  }
}

// Resolves to whether the clipboard took the picture.
export function copyVideoFrame(cameraPicture: CameraPicture): Promise<boolean> {
  return copyPicture(captureFrame(cameraPicture));
}

// "COETC-0022_camara-1_2026-12-27_16-01-30.png", in Montevideo time.
function buildFileName(busLabel: string, channel: number, takenAt: number): string {
  const moment: string = new Date(takenAt).toLocaleString("sv-SE", { timeZone: "America/Montevideo" }).replace(" ", "_").replace(/:/g, "-");
  return `${busLabel}_camara-${channel}_${moment}.png`;
}

// Saves the frame as a file and copies the same frame. Resolves to whether the clipboard took it.
export async function downloadVideoFrame(cameraPicture: CameraPicture, busLabel: string, channel: number): Promise<boolean> {
  const fileName: string = buildFileName(busLabel, channel, cameraPicture.takenAt);
  const picture: Promise<Blob> = captureFrame(cameraPicture);
  const copying: Promise<boolean> = copyPicture(picture);
  const pictureUrl: string = URL.createObjectURL(await picture);
  const link: HTMLAnchorElement = document.createElement("a");
  link.href = pictureUrl;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(pictureUrl), 10000);
  return copying;
}
