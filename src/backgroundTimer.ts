// A timer that keeps its time with the page out of view. The browser slows the timers of a hidden page down to one a
// minute, but not those of a worker, so a small worker counts the time and tells the page. Used for what must go on
// with nobody looking: following the buses (src/busCameras/useBusCameras.ts) and recording and sharing what they see
// (src/busCameras/useIncidentRecordings.ts).

// Receives {identifier, milliseconds} and answers the identifier when the time is up.
const WORKER_CODE: string = "onmessage = ({ data }) => setTimeout(() => postMessage(data.identifier), data.milliseconds);";

const waitingCallbacks: Map<number, () => void> = new Map();
let lastIdentifier: number = 0;
// Undefined before the first use; null where the browser does not allow the worker.
let timerWorker: Worker | null | undefined;

function getTimerWorker(): Worker | null {
  if (timerWorker !== undefined) return timerWorker;
  try {
    const worker: Worker = new Worker(URL.createObjectURL(new Blob([WORKER_CODE], { type: "text/javascript" })));
    worker.onmessage = ({ data }: MessageEvent<number>) => {
      const callback: (() => void) | undefined = waitingCallbacks.get(data);
      waitingCallbacks.delete(data);
      callback?.();
    };
    timerWorker = worker;
  } catch {
    timerWorker = null;
  }
  return timerWorker;
}

// Calls back once after that time. Returns how to cancel it.
export function startBackgroundTimer(callback: () => void, milliseconds: number): () => void {
  const worker: Worker | null = getTimerWorker();
  if (!worker) {
    const timer: number = window.setTimeout(callback, milliseconds);
    return () => window.clearTimeout(timer);
  }
  const identifier: number = ++lastIdentifier;
  waitingCallbacks.set(identifier, callback);
  worker.postMessage({ identifier, milliseconds });
  return () => waitingCallbacks.delete(identifier);
}

export function waitInBackground(milliseconds: number): Promise<void> {
  return new Promise<void>((resolve) => startBackgroundTimer(resolve, milliseconds));
}
