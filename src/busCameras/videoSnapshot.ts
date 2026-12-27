// Pictures of a live bus camera. src/components/BusCameraVideo.tsx calls these from its "Copiar" and "Descargar"
// buttons. Both leave the picture in the clipboard; the second also saves it as a file.

// The frame on screen, at the camera's own size, as PNG (the only picture format every clipboard accepts).
function captureFrame(videoElement: HTMLVideoElement): Promise<Blob> {
  const canvas: HTMLCanvasElement = document.createElement("canvas");
  canvas.width = videoElement.videoWidth;
  canvas.height = videoElement.videoHeight;
  canvas.getContext("2d")!.drawImage(videoElement, 0, 0);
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
export function copyVideoFrame(videoElement: HTMLVideoElement): Promise<boolean> {
  return copyPicture(captureFrame(videoElement));
}

// "COETC-0022_camara-1_2026-12-27_16-01-30.png", in Montevideo time.
function buildFileName(busLabel: string, channel: number): string {
  const moment: string = new Date().toLocaleString("sv-SE", { timeZone: "America/Montevideo" }).replace(" ", "_").replace(/:/g, "-");
  return `${busLabel}_camara-${channel}_${moment}.png`;
}

// Saves the frame as a file and copies the same frame. Resolves to whether the clipboard took it.
export async function downloadVideoFrame(videoElement: HTMLVideoElement, busLabel: string, channel: number): Promise<boolean> {
  const fileName: string = buildFileName(busLabel, channel);
  const picture: Promise<Blob> = captureFrame(videoElement);
  const copying: Promise<boolean> = copyPicture(picture);
  const pictureUrl: string = URL.createObjectURL(await picture);
  const link: HTMLAnchorElement = document.createElement("a");
  link.href = pictureUrl;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(pictureUrl), 10000);
  return copying;
}
