// The shared "Reporte de tránsito" document as this browser sees it: reads ?src=dayreport (apps-script/DayReport.gs)
// every 10 seconds while the document, or an incident of the map, is on screen, and sends each change an operator makes. A change shows at once and
// goes back if the server refuses it. App.tsx calls it; ReportDocument.tsx and FeaturePopup.tsx use the answer.
//
// `useControllerDayLog` is the other half: browsers that can read Omnia tell the server which controllers are off or
// flashing, so the document has the whole day and also works in the browsers without the CGM Conector. App.tsx calls it.

import { useCallback, useEffect, useRef, useState } from "react";
import type { DayReportEdit, DayReportEditRequest, DayReportResponse } from "../../shared/types";
import { fetchApiText, friendlyLoadError, postApiJson } from "../api";
import { montevideoToday } from "../travelTimes/timeWindow";
import type { ControllerStatus, OmniaController } from "../controllers/useControllerStatus";
import { downStatusOf } from "./reportContent";

const POLL_MILLISECONDS: number = 10000;
const POLL_TIMEOUT_MILLISECONDS: number = 25000;
// The same list is sent again this often, in case another browser with an older reading sent its own after it.
const CONTROLLER_RESEND_MILLISECONDS: number = 5 * 60000;

export interface DayReport {
  report: DayReportResponse | null;
  errorMessage: string;
  // Changes one row for everyone; null forgets what was changed in it.
  changeRow: (key: string, edit: DayReportEdit | null) => void;
}

// What the detail of an accident needs to show and change its "Afectación", shared with the document (App.tsx builds it).
export interface ReportEditing {
  edits: Record<string, DayReportEdit>;
  // False until the changes of the others were read: writing over a row before that could undo one of them.
  isLoaded: boolean;
  changeRow: (key: string, edit: DayReportEdit | null) => void;
}

export function useDayReport(isShown: boolean, userName: string, onNotify: (message: string, isOk: boolean) => void): DayReport {
  const [report, setReport] = useState<DayReportResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>("");
  // Counts the changes sent, and the ones without an answer: a reading asked for before a change must not undo it.
  const changeNumberReference = useRef<number>(0);
  const waitingChangesReference = useRef<number>(0);
  const reportReference = useRef<DayReportResponse | null>(null);
  reportReference.current = report;

  const load = useCallback(async (): Promise<void> => {
    const changeNumber: number = changeNumberReference.current;
    try {
      const answer: DayReportResponse = JSON.parse(await fetchApiText("dayreport", {}, POLL_TIMEOUT_MILLISECONDS));
      if (waitingChangesReference.current || changeNumber !== changeNumberReference.current) return;
      setReport(answer);
      setErrorMessage("");
    } catch (error) {
      setErrorMessage(friendlyLoadError(error instanceof Error ? error.message : String(error)));
    }
  }, []);

  useEffect(() => {
    if (!isShown) return undefined;
    void load();
    const timer: number = window.setInterval(() => !document.hidden && void load(), POLL_MILLISECONDS);
    return () => window.clearInterval(timer);
  }, [isShown, load]);

  const changeRow = useCallback((key: string, edit: DayReportEdit | null): void => {
    // From the map a row can be added before the document was ever loaded.
    const current: DayReportResponse = reportReference.current ?? { day: montevideoToday(), events: {}, controllers: {}, edits: {}, serverTime: Date.now() };
    const edits: Record<string, DayReportEdit> = { ...current.edits };
    if (edit) edits[key] = { ...edit, userName };
    else delete edits[key];
    const next: DayReportResponse = { ...current, edits };
    reportReference.current = next;
    setReport(next);
    changeNumberReference.current += 1;
    waitingChangesReference.current += 1;
    const request: DayReportEditRequest = { action: "dayReportEdit", day: current.day, key, edit, userName };
    let refusal: string = "";
    postApiJson<DayReportResponse>(request)
      .then((answer: DayReportResponse) => {
        if (answer.error) refusal = answer.error;
        // With another change on its way, this answer does not have it yet.
        else if (waitingChangesReference.current === 1) setReport(answer);
      })
      .catch((error: unknown) => {
        refusal = "No se pudo guardar: " + friendlyLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        waitingChangesReference.current -= 1;
        if (refusal) onNotify(refusal, false);
        if (!waitingChangesReference.current && refusal) void load();
      });
  }, [load, onNotify, userName]);

  return { report, errorMessage, changeRow };
}

export function useControllerDayLog({ controllers, loadedAt, errorMessage }: ControllerStatus): void {
  const lastSentReference = useRef<{ signature: string; at: number }>({ signature: "", at: 0 });
  useEffect(() => {
    // Without a good reading an empty list would say that every controller came back.
    if (!loadedAt || errorMessage || !controllers.length) return;
    const down: OmniaController[] = controllers.filter((controller: OmniaController) => downStatusOf(controller.status));
    const signature: string = down.map((controller: OmniaController) => `${controller.identifier}=${controller.status}`).sort().join("|");
    const lastSent = lastSentReference.current;
    if (lastSent.at && signature === lastSent.signature && Date.now() - lastSent.at < CONTROLLER_RESEND_MILLISECONDS) return;
    lastSentReference.current = { signature, at: Date.now() };
    const request = {
      action: "dayReportControllers",
      controllers: down.map((controller: OmniaController) => ({ identifier: controller.identifier, number: controller.shortNumber, corner: controller.intersection, status: controller.status, since: controller.alarmSince })),
    };
    const forget = (reason: unknown): void => {
      // Tried again with the next reading of Omnia after a minute.
      lastSentReference.current = { signature, at: Date.now() - CONTROLLER_RESEND_MILLISECONDS + 60000 };
      console.warn("[day report] controllers not saved:", reason);
    };
    postApiJson<{ error?: string }>(request)
      .then((answer: { error?: string }) => answer.error && forget(answer.error))
      .catch(forget);
  }, [controllers, loadedAt, errorMessage]);
}
