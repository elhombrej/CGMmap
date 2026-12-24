// "Diagnosticar" of the plan check drawer (src/components/PlanCheckDrawer.tsx), for when Omnia does not answer as
// expected. It asks for one controller's history in several ways, changing one thing at a time from the request
// planCheck.ts sends, and writes a plain-text report of what came back, to be copied and sent to whoever fixes it.
// The report holds only controller data; no password or session cookie is ever in it.

import { connectorFetchText, connectorVersion } from "../connector/extensionConnector";
import { buildHistoryBody, historyStartText, parseOmniaDate, formatMontevideoDateTime, STATUS_REPORT_URL, type RoadsideUnitEntry } from "./planCheck";

// Enough of an answer to see its shape without filling the report.
const ANSWER_PREVIEW_CHARACTERS: number = 700;

// One way of asking.
interface Attempt {
  name: string;
  body: Record<string, unknown>;
}

// "12/22/2026 17:26:0", two days before now on the UTC clock, as Omnia's own page appeared to send it.
function twoDaysAgoText(): string {
  const start: Date = new Date(Date.now() - 2 * 86400000);
  return `${start.getUTCMonth() + 1}/${start.getUTCDate()}/${start.getUTCFullYear()} ${start.getUTCHours()}:${start.getUTCMinutes()}:0`;
}

// Sends one attempt and describes the answer. Never throws: a failure is part of the report.
async function describeAttempt(attempt: Attempt): Promise<string> {
  const lines: string[] = [`--- ${attempt.name}`, `enviado: ${JSON.stringify(attempt.body)}`];
  try {
    const text: string = await connectorFetchText(STATUS_REPORT_URL, { method: "POST", body: JSON.stringify(attempt.body), contentType: "application/json; charset=utf-8" });
    lines.push(`respuesta: ${text.length} caracteres`);
    try {
      const answer: { d?: { lstRoadsideUnits?: RoadsideUnitEntry[]; RowCount?: number } } = JSON.parse(text);
      const entries: RoadsideUnitEntry[] = answer.d?.lstRoadsideUnits ?? [];
      lines.push(`registros: ${entries.length} (RowCount ${answer.d?.RowCount ?? "?"})`);
      if (entries.length) {
        const times: number[] = entries.map((entry: RoadsideUnitEntry) => parseOmniaDate(entry.StatusTime));
        lines.push(`del ${formatMontevideoDateTime(Math.min(...times))} al ${formatMontevideoDateTime(Math.max(...times))}`);
        lines.push(`controlador devuelto: ${entries[0].ExternalCode.trim()}`);
      }
    } catch {
      lines.push("la respuesta no es JSON (¿página de ingreso de Omnia?)");
    }
    lines.push(`inicio: ${text.slice(0, ANSWER_PREVIEW_CHARACTERS)}`);
  } catch (error) {
    lines.push(`error: ${error instanceof Error ? error.message : String(error)}`);
  }
  return lines.join("\n");
}

// Runs the attempts one after another and returns the whole report. `controllerId` is the id Omnia's map layer
// gives this controller (null if unknown), which is not always the same number as the SPOT.
export async function diagnoseController(spot: number, day: string, controllerId: string | null): Promise<string> {
  const toolBody: Record<string, unknown> = buildHistoryBody(spot, historyStartText(day), 0);
  const attempts: Attempt[] = [
    { name: "1. como lo pide la herramienta", body: toolBody },
    { name: "2. desde hace dos días, con hora (como la página de Omnia)", body: buildHistoryBody(spot, twoDaysAgoText(), 0) },
    { name: "3. sin fecha de inicio", body: buildHistoryBody(spot, null, 0) },
    { name: "4. sin la lista de áreas", body: { ...toolBody, sArea: `ControllerID = ${spot}` } },
  ];
  if (controllerId && controllerId !== String(spot)) {
    attempts.push({ name: `5. con el ControllerID del mapa (${controllerId})`, body: buildHistoryBody(Number(controllerId), historyStartText(day), 0) });
  }
  const reports: string[] = [];
  for (const attempt of attempts) reports.push(await describeAttempt(attempt));
  return [
    `Diagnóstico de Validar planes · SPOT ${spot}`,
    `Mapa ${__APP_VERSION__} · CGM Conector ${connectorVersion() ?? "no instalado"} · ${new Date().toISOString()}`,
    `ControllerID según el mapa de Omnia: ${controllerId ?? "no se conoce"}`,
    ...reports,
  ].join("\n\n");
}
