// What is taken out of a live bus camera (src/components/BusCameraVideo.tsx) or of a recording
// (src/components/IncidentRecordings.tsx): "Copiar" puts the picture in the clipboard, and the download
// buttons save the files of src/busCameras/recordingFile.ts.

// The whole picture, whatever the zoom on screen, at the camera's own size, as PNG (the only picture format every
// clipboard accepts).
function captureFrame(source: HTMLVideoElement | HTMLCanvasElement): Promise<Blob> {
  const width: number = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const height: number = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const canvas: HTMLCanvasElement = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(source, 0, 0, width, height);
  return new Promise((resolve, reject) => canvas.toBlob((picture: Blob | null) => (picture ? resolve(picture) : reject(new Error("imagen vacía"))), "image/png"));
}

// Copies the picture of the video that plays, or of the canvas with the last picture of one that was cut. Must run from
// a click, which is why the clipboard gets the picture still on its way. Resolves to whether the clipboard took it.
export async function copyVideoFrame(source: HTMLVideoElement | HTMLCanvasElement): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": captureFrame(source) })]);
    return true;
  } catch {
    return false;
  }
}

// "COETC-0022_camara-1_2026-12-27_16-01-30.mp4", in Montevideo time.
export function buildFileName(busLabel: string, channel: number, startedAt: number, extension: string): string {
  const moment: string = new Date(startedAt).toLocaleString("sv-SE", { timeZone: "America/Montevideo" }).replace(" ", "_").replace(/:/g, "-");
  return `${busLabel}_camara-${channel}_${moment}.${extension}`;
}

// Saves something as a file in the operator's downloads.
export function saveFile(contents: Blob, fileName: string): void {
  const contentsUrl: string = URL.createObjectURL(contents);
  const link: HTMLAnchorElement = document.createElement("a");
  link.href = contentsUrl;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(contentsUrl), 60000);
}
