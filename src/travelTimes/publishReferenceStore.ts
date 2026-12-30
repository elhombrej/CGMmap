// Where the travel-times drawer gets its history. "Para publicar" (PublishList.tsx) asks for the one in use before
// every calculation, and "Configuración" (TravelTimesSettings.tsx) shows it, reads a new workbook and saves it for all.
//
// The history in use is the last one an operator saved (?src=tthistory, apps-script/TravelTimesHistory.gs). Without
// one, it is the one published with the map (publishReference.json).

import { fetchApiText, postApiJson } from "../api";
import type { PublishReference } from "./publishCalculator";
import { applyHistory, type SavedTravelTimeHistory, type TravelTimeHistory } from "./publishHistory";
import type { WorkbookHistory } from "./historyWorkbook";
import type { HistoryWorkerAnswer, HistoryWorkerRequest } from "./historyWorker";

export interface HistoryInUse {
  reference: PublishReference;
  // Who saved it, or null for the one published with the map.
  saved: { by: string; at: number } | null;
  // The saved history could not be read just now, so this is the last one known, which may be older.
  isUnconfirmed: boolean;
}

const HISTORY_TIMEOUT_MILLISECONDS: number = 20000;

// About 130 KB, so it is loaded with the first calculation instead of with the page.
let publishedReferencePromise: Promise<PublishReference> | null = null;
export function loadPublishedReference(): Promise<PublishReference> {
  publishedReferencePromise ??= import("./publishReference.json").then((module) => module.default as unknown as PublishReference);
  return publishedReferencePromise;
}

let lastKnownHistory: HistoryInUse | null = null;

function rememberHistory(reference: PublishReference, history: SavedTravelTimeHistory | null): HistoryInUse {
  lastKnownHistory = history
    ? { reference: applyHistory(reference, history), saved: { by: history.savedBy, at: history.savedAt }, isUnconfirmed: false }
    : { reference, saved: null, isUnconfirmed: false };
  return lastKnownHistory;
}

export async function loadHistoryInUse(): Promise<HistoryInUse> {
  const reference: PublishReference = await loadPublishedReference();
  try {
    return rememberHistory(reference, JSON.parse(await fetchApiText("tthistory", {}, HISTORY_TIMEOUT_MILLISECONDS)) as SavedTravelTimeHistory | null);
  } catch (error) {
    console.warn("[Mapa CGM] histórico de tiempos de viaje:", error);
    return { ...(lastKnownHistory ?? { reference, saved: null }), isUnconfirmed: true };
  }
}

// Replaces the history for every operator. Rejects with a message for the operator when the server refuses it.
export async function saveHistory(history: TravelTimeHistory, userName: string): Promise<HistoryInUse> {
  const answer: { history?: SavedTravelTimeHistory; error?: string } = await postApiJson({ action: "travelTimeHistory", history, userName });
  if (!answer.history) throw new Error(answer.error || "El servidor no guardó el histórico.");
  return rememberHistory(await loadPublishedReference(), answer.history);
}

// Reads a workbook in a worker. `cancel` stops it; the promise then never settles.
export function readHistoryFile(file: File, reference: PublishReference, onProgress: (part: number) => void): { result: Promise<WorkbookHistory>; cancel: () => void } {
  const worker: Worker = new Worker(new URL("./historyWorker.ts", import.meta.url), { type: "module" });
  const result: Promise<WorkbookHistory> = new Promise((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<HistoryWorkerAnswer>): void => {
      if (event.data.kind === "progress") return onProgress(event.data.part);
      worker.terminate();
      if (event.data.kind === "done") resolve(event.data.result);
      else reject(new Error(event.data.message));
    };
    worker.onerror = (): void => {
      worker.terminate();
      reject(new Error("No se pudo leer la planilla en este navegador."));
    };
    worker.postMessage({ file, reference } satisfies HistoryWorkerRequest);
  });
  const cancel = (): void => {
    worker.onmessage = null;   // an answer already on its way must not arrive after the cancel
    worker.terminate();
  };
  return { result, cancel };
}
