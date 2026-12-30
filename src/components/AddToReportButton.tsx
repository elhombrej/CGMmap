// "Agregar al reporte" in the detail of a congestion, an accident or a stopped vehicle (FeaturePopup.tsx): puts it in the
// shared "Reporte de tránsito" document (src/components/ReportDocument.tsx), and takes it out again. A congestion or a
// stopped vehicle is a line of "Observaciones"; an accident goes to its own table with what it blocks and in
// which direction (useSharedReportChoices in FeaturePopup.tsx).
// Only shown in report time, Monday to Friday until 18:00; the document itself is always there.

import type { ReactElement } from "react";
import type { DayReportEdit } from "../../shared/types";
import { useIsReportTime } from "../dayReport/useIsReportTime";
import { Icon } from "../icons";

// The shared changes of the document and how to add one, from src/dayReport/useDayReport.ts through App.tsx.
export interface ReportEditing {
  edits: Record<string, DayReportEdit>;
  // False until the changes of the others were read: writing over a row before that could undo one of them.
  isLoaded: boolean;
  changeRow: (key: string, edit: DayReportEdit | null) => void;
}

interface AddToReportButtonProps {
  reportEditing: ReportEditing;
  // The row's key for each report of the incident; the first one names a new row.
  rowKeys: string[];
  // Whether the document already has it without anyone adding it (an accident marked "Visto").
  isIncluded: boolean;
  // Read when clicked: the corners may still be on their way before.
  buildRow: () => Promise<Pick<DayReportEdit, "section" | "place" | "detail">>;
  onNotify: (message: string, isOk: boolean) => void;
}

export function AddToReportButton({ reportEditing, rowKeys, isIncluded, buildRow, onNotify }: AddToReportButtonProps): ReactElement | null {
  const isReportTime: boolean = useIsReportTime();
  if (!isReportTime) return null;
  const { edits, changeRow } = reportEditing;
  const changedKey: string | undefined = rowKeys.find((key: string) => edits[key]);
  const state: DayReportEdit["state"] | undefined = changedKey ? edits[changedKey].state : undefined;
  const isInReport: boolean = state === "added" || (isIncluded && state !== "removed");
  const key: string = changedKey ?? rowKeys[0];

  const toggle = async (): Promise<void> => {
    const row = await buildRow();
    // Out of the report, an accident still keeps the "Afectación" that the map shows to everyone.
    if (isInReport) changeRow(key, isIncluded || row.detail ? { state: isIncluded ? "removed" : "edited", section: row.section, detail: row.detail } : null);
    else changeRow(key, { state: "added", ...row });
    onNotify(isInReport ? "Quitado del reporte" : "Agregado al reporte", true);
  };

  return (
    <button type="button" className="button" aria-pressed={isInReport} onClick={() => void toggle()} title="Reporte de comunicación, pestaña Documento">
      <Icon name={isInReport ? "x" : "plus"} size={14} /> {isInReport ? "Quitar del reporte" : "Agregar al reporte"}
    </button>
  );
}
