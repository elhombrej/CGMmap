// Worker that reads the workbook dropped in "Configuración" (historyWorkbook.ts), so the map keeps moving while half a
// gigabyte of history goes by. TravelTimesSettings.tsx starts one per file through readHistoryFile (publishReferenceStore.ts).

import type { PublishReference } from "./publishCalculator";
import { readHistoryWorkbook, WorkbookProblem, type WorkbookHistory } from "./historyWorkbook";

export interface HistoryWorkerRequest {
  file: File;
  reference: PublishReference;
}

export type HistoryWorkerAnswer = { kind: "progress"; part: number } | { kind: "done"; result: WorkbookHistory } | { kind: "problem"; message: string };

const answer = (message: HistoryWorkerAnswer): void => self.postMessage(message);

self.onmessage = async (event: MessageEvent<HistoryWorkerRequest>): Promise<void> => {
  let lastPercent: number = -1;
  try {
    const result: WorkbookHistory = await readHistoryWorkbook(event.data.file, event.data.reference, (part: number) => {
      const percent: number = Math.floor(part * 100);
      if (percent === lastPercent) return;
      lastPercent = percent;
      answer({ kind: "progress", part });
    });
    answer({ kind: "done", result });
  } catch (error) {
    if (!(error instanceof WorkbookProblem)) console.warn("[Mapa CGM] planilla:", error);
    answer({ kind: "problem", message: error instanceof WorkbookProblem ? error.message : "No se pudo leer la planilla. Probá guardarla de nuevo en Excel." });
  }
};
