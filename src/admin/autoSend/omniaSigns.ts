// Publishes a message on a road sign through Omnia, with the same requests as Omnia's own "Send Message" window (read from a
// recording of 2026-12-31). ManualSendPanel.tsx is the only one that uses it, always from an administrator's click.
//
// Omnia keeps the message being written under an id that the browser makes up (`vmsPageId`), and every request names it. So:
//   prepareMessage: opens the sign, loads its template and writes each line. The road shows nothing yet.
//   sendPrepared:   puts it in the sign's queue for its hours. This is the only request that publishes.
//   findInQueue:    reads the queue again and compares it with what was sent.
//
// Omnia answers every step with the whole message as it holds it, so each step is checked before going on.

import { connectorFetchText } from "../../connector/extensionConnector";
import { omniaFetchText } from "../../controllers/omniaSession";
import { recordDiagnostic } from "../../diagnosticLog";
import { PICTURE_PAGE_TEXT, type SignTemplate } from "./signMessages";

const OMNIA_ADDRESS: string = "http://10.210.0.107";
// Omnia's list of windows for the user signed in. The one that sends messages is there only for who may use it, with the
// numbers that identify the user.
const OMNIA_WINDOWS_URL: string = `${OMNIA_ADDRESS}/Omnia/WebDesktopApp/Frontend/2/OmniaModulesHandler.ashx?fileId=layout-modules.js`;
const EDIT_PAGE_PATH: string = "/VmsDataService/VmsDesignerEditPage.aspx";
const SIGN_SERVICE_URL: string = `${OMNIA_ADDRESS}/VmsDataService/VmsDataServiceHandler.ashx`;
// What operators use for the travel times; the messages under them have 2 and 1.
export const MESSAGE_PRIORITY: number = 8;

// ---- What Omnia answers, only the parts used here ----

interface OmniaTextUnit {
  Tag: string;
  Text?: { Text: string | null } | null;
}

interface OmniaPage {
  LayoutName: string;
  Modules: { Content: Record<string, { VirtualUnits: OmniaTextUnit[] }> }[];
}

interface OmniaQueueEntry {
  uiQueueId: number;
  priority: number;
  // "2026-12-31T18:30:00", in Montevideo.
  validFrom: string;
  validTo: string;
}

interface OmniaQueueLine {
  uiQueueId: number;
  pageIndex: number;
  virtualUnitId: number;
  message: string;
}

interface OmniaAnswer {
  CanSendMessage: boolean;
  VmsPanel: {
    pageIndex: number;
    PanelStatus: Record<string, OmniaPage>;
    PanelInfo: {
      Panel: { panelId: number; name: string };
      Diagno: { status: number; description: string } | null;
      VuQueue: OmniaQueueEntry[] | null;
      VuQueueDetails: OmniaQueueLine[] | null;
    };
  };
}

// ---- What the panel gets ----

export interface MessageHours {
  // "2026-12-31", "18:30" and "19:00", in Montevideo.
  day: string;
  start: string;
  end: string;
}

export interface QueuedMessage {
  queueId: number;
  priority: number;
  validFrom: string;
  validTo: string;
  pages: string[][];
}

export interface PreparedMessage {
  pageId: string;
  access: OmniaAccess;
  signId: number;
  // The sign's name in Omnia.
  omniaSignName: string;
  hours: MessageHours;
  // The text as Omnia holds it.
  pages: string[][];
  layoutName: string;
  // The sign's queue just before sending.
  queue: QueuedMessage[];
  // Omnia's word for the state of the sign when it is not working; empty when it is.
  faultText: string;
  preparedAt: number;
}

// "queued": in the queue with the same text and hours. "different": it is there with another text. "missing": not there.
export interface QueueCheck {
  state: "queued" | "different" | "missing";
  message: QueuedMessage | null;
}

// The user of the Omnia session of this browser, with what its messages window is opened with.
export interface OmniaAccess {
  userId: number;
  omniaUserId: number;
  authorization: string;
  requestStatus: number;
}

// ---- Reading the answers ----

function pagesInOrder(answer: OmniaAnswer): OmniaPage[] {
  const pages: Record<string, OmniaPage> = answer.VmsPanel.PanelStatus;
  return Object.keys(pages).sort((first: string, second: string) => Number(first.replace(/\D/g, "")) - Number(second.replace(/\D/g, ""))).map((key: string) => pages[key]);
}

function textUnits(page: OmniaPage): OmniaTextUnit[] {
  return page.Modules.flatMap((module) => Object.values(module.Content).flatMap((content) => content.VirtualUnits)).filter((unit: OmniaTextUnit) => Boolean(unit.Text));
}

function pageLines(page: OmniaPage): string[] {
  const units: OmniaTextUnit[] = textUnits(page);
  return units.length ? units.map((unit: OmniaTextUnit) => unit.Text?.Text ?? "") : [PICTURE_PAGE_TEXT];
}

// "{TA:Arial,0,20,1,0,16777215}POR RAMBLA 13'#" is the line "POR RAMBLA 13'"; a picture is only its file name.
function queueLineText(message: string): string {
  return /^\{TA:/.test(message) ? message.replace(/^\{TA:[^}]*\}/, "").replace(/#$/, "") : PICTURE_PAGE_TEXT;
}

function readQueue(answer: OmniaAnswer): QueuedMessage[] {
  const { VuQueue, VuQueueDetails } = answer.VmsPanel.PanelInfo;
  return (VuQueue ?? []).map((entry: OmniaQueueEntry) => {
    const pages: string[][] = [];
    (VuQueueDetails ?? [])
      .filter((line: OmniaQueueLine) => line.uiQueueId === entry.uiQueueId)
      .sort((first: OmniaQueueLine, second: OmniaQueueLine) => first.pageIndex - second.pageIndex || first.virtualUnitId - second.virtualUnitId)
      .forEach((line: OmniaQueueLine) => (pages[line.pageIndex] ??= []).push(queueLineText(line.message)));
    return { queueId: entry.uiQueueId, priority: entry.priority, validFrom: entry.validFrom, validTo: entry.validTo, pages };
  });
}

function isSameText(first: string[][], second: string[][]): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}

// ---- Asking ----

// Asked without omniaFetchText on purpose: that one may repeat a request, and sending twice would publish twice.
async function askSignService(functionName: string, parameters: Record<string, string>): Promise<OmniaAnswer> {
  const query: string = Object.entries({ function: functionName, ...parameters, _dc: String(Date.now()) })
    .map(([name, value]: [string, string]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");
  const text: string = await connectorFetchText(`${SIGN_SERVICE_URL}?${query}`);
  let answer: Partial<OmniaAnswer> | null = null;
  try {
    answer = JSON.parse(text);
  } catch {
    // Not JSON: the error below says it.
  }
  if (!answer?.VmsPanel?.PanelInfo || !answer.VmsPanel.PanelStatus) throw new Error(`Omnia no respondió como se esperaba (${functionName})`);
  return answer as OmniaAnswer;
}

// Who is signed in to Omnia here and whether it may send messages. Signs in with the map's account when nobody is.
async function readAccess(): Promise<OmniaAccess> {
  const windowsText: string = await omniaFetchText(OMNIA_WINDOWS_URL, {}, (text: string) => text.includes("MyDesktop"));
  if (!windowsText.includes("MyDesktop")) throw new Error("No hay una sesión de Omnia abierta en este navegador y el mapa no pudo ingresar.");
  const addresses: string[] = windowsText.match(/\/VmsDataService\/VmsDesignerEditPage\.aspx\?[^'"\s]+/g) ?? [];
  // The same page with isedit=0 is the window that only shows the queue.
  const options: URLSearchParams | undefined = addresses.map((address: string) => new URLSearchParams(address.split("?")[1])).find((candidate: URLSearchParams) => candidate.get("isedit") === "1");
  const access: OmniaAccess = {
    userId: Number(options?.get("userid")),
    omniaUserId: Number(options?.get("omniaUserId")),
    authorization: options?.get("auth") ?? "",
    requestStatus: Number(options?.get("rqStatus")),
  };
  if (!options || !access.userId || !access.omniaUserId || !access.authorization) {
    throw new Error("La cuenta de Omnia abierta en este navegador no tiene permiso para enviar mensajes a los carteles.");
  }
  return access;
}

// The same shape as Omnia's page: the date and time without zeros in front.
function newPageId(): string {
  const now: Date = new Date();
  return `vmsPageEdit_${[now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds()].join("-")}`;
}

// Opens the sign in a new editing page, as its window does. Changes nothing on the sign.
function openSign(access: OmniaAccess, signId: number, pageId: string): Promise<OmniaAnswer> {
  const parameters: Record<string, number | string> = {
    editWindowWidth: 950, editWindowHeigth: 700, queueWindowHeigth: 700, queueWindowWidth: 700, proposalWindowHeigth: 700, proposalWindowWidth: 550,
    IdScenario: -1, multimsg: -1, Details: -1, Language: "es", IsRightToLeft: -1, rqStatus: access.requestStatus, IsDiagno: -1, IsEdit: 1, IdVms: signId,
    IsBarChart: -1, BarChartEvtCode: "", HasQueue: 1, IsCommand: -1, VuQueue: 1, VuProposal: -1, IdProposal: -1, IdQueue: -1, IsAddTemplate: -1,
    IsAddStyleLayout: -1, UserId: access.userId, IsTest: -1, Auth: access.authorization, HistoryTime: "", Caller: "mistic", OmniaUserId: access.omniaUserId,
  };
  return askSignService("Init", { parameters: JSON.stringify(parameters), urlImages: `${OMNIA_ADDRESS}/VmsDataService/Images/`, vmsPageId: pageId });
}

function editPageUrl(access: OmniaAccess, signId: number): string {
  const options: URLSearchParams = new URLSearchParams({
    hasqueue: "1", rqStatus: String(access.requestStatus), auth: access.authorization, vuqueue: "1", userid: String(access.userId), isedit: "1", LANG: "es",
    omniaUserId: String(access.omniaUserId), tabid: "vmssendmessage2", id: String(signId),
  });
  return `${OMNIA_ADDRESS}${EDIT_PAGE_PATH}?${options}`;
}

// Omnia's page replaces these characters before sending a line.
function escapeLine(line: string): string {
  return line.replace(/\+/g, "[PLUZ!").replace(/&/g, "[AMP!").replace(/#/g, "[HASH!");
}

// Writes `wantedPages` in Omnia for the sign, checking every step. Nothing reaches the road.
export async function prepareMessage(template: SignTemplate, wantedPages: string[][], hours: MessageHours, onProgress: (text: string) => void): Promise<PreparedMessage> {
  if (!template.omnia) throw new Error("Falta confirmar qué cartel es en Omnia.");
  const { signId, libraryId } = template.omnia;
  onProgress("Revisando el permiso en Omnia…");
  const access: OmniaAccess = await readAccess();

  onProgress("Abriendo el cartel…");
  const pageId: string = newPageId();
  await connectorFetchText(editPageUrl(access, signId));
  const opened: OmniaAnswer = await openSign(access, signId, pageId);
  if (!opened.CanSendMessage) throw new Error("Omnia dice que esta cuenta no puede enviar mensajes a este cartel.");
  if (opened.VmsPanel.PanelInfo.Panel.panelId !== signId) throw new Error("Omnia abrió otro cartel.");
  await askSignService("ResetEditPage", { vmsPageId: pageId });

  onProgress("Cargando la plantilla…");
  let answer: OmniaAnswer = await askSignService("GridRepositoryMessageSelect", {
    libraryId: String(libraryId), replaceCurrentEditContent: "true", isMultiLibraryMessage: "false", multiLibraryMessageUsedPages: "0", vmsPageId: pageId,
  });
  const templatePages: string[][] = pagesInOrder(answer).map(pageLines);
  const hasSameShape: boolean = templatePages.length === wantedPages.length && templatePages.every((lines: string[], pageIndex: number) =>
    lines.length === wantedPages[pageIndex].length && (lines[0] === PICTURE_PAGE_TEXT) === (wantedPages[pageIndex][0] === PICTURE_PAGE_TEXT));
  if (!hasSameShape) throw new Error("La plantilla del cartel cambió en Omnia; no se escribió nada.");

  for (let pageIndex: number = 0; pageIndex < wantedPages.length; pageIndex++) {
    if (isSameText([pageLines(pagesInOrder(answer)[pageIndex])], [wantedPages[pageIndex]])) continue;
    onProgress(`Escribiendo la página ${pageIndex + 1}…`);
    while (answer.VmsPanel.pageIndex < pageIndex) {
      const previousIndex: number = answer.VmsPanel.pageIndex;
      answer = await askSignService("ButtonSequenceClick", { buttonId: "next", vmsPageId: pageId });
      if (answer.VmsPanel.pageIndex !== previousIndex + 1) throw new Error("Omnia no pasó a la página siguiente; no se envió nada.");
    }
    const units: OmniaTextUnit[] = textUnits(pagesInOrder(answer)[pageIndex]);
    for (let lineIndex: number = 0; lineIndex < units.length; lineIndex++) {
      const wantedLine: string = wantedPages[pageIndex][lineIndex];
      if (units[lineIndex].Text?.Text === wantedLine) continue;
      // One at a time: Omnia keeps a single copy of the message.
      answer = await askSignService("textBoxChange", { textBoxId: `Text_${units[lineIndex].Tag}`, textBoxValue: escapeLine(wantedLine), vmsPageId: pageId });
    }
  }

  const pages: OmniaPage[] = pagesInOrder(answer);
  const writtenPages: string[][] = pages.map(pageLines);
  if (!isSameText(writtenPages, wantedPages)) throw new Error("Omnia no guardó el texto como se escribió; no se envió nada.");
  const { Panel, Diagno } = opened.VmsPanel.PanelInfo;
  return {
    pageId, access, signId, omniaSignName: Panel.name, hours, pages: writtenPages,
    layoutName: pages[answer.VmsPanel.pageIndex].LayoutName,
    queue: readQueue(opened),
    faultText: Diagno && Diagno.status !== 0 ? Diagno.description || "con falla" : "",
    preparedAt: Date.now(),
  };
}

// "2026-12-31" and "09:05" -> "2026-12-31-9-5", as Omnia's page writes it.
function omniaDate(day: string, time: string): string {
  return [...day.split("-"), ...time.split(":")].map(Number).join("-");
}

// Puts the prepared message in the sign's queue: from here on it is real. The answer still shows the queue without it, so
// findInQueue has to look for it afterwards, also when this fails: a lost answer does not mean that Omnia did not save it.
export async function sendPrepared(prepared: PreparedMessage): Promise<void> {
  const { pageId, layoutName, hours, signId } = prepared;
  recordDiagnostic(`cartel ${signId}: se envía el mensaje de ${hours.start} a ${hours.end}`);
  await askSignService("SendMessageClick", {
    layoutName: btoa(layoutName), dateStart: omniaDate(hours.day, hours.start), dateEnd: omniaDate(hours.day, hours.end),
    priority: String(MESSAGE_PRIORITY), flashingOn: "false", vmsPageId: pageId,
  });
}

// Looks for the message among those that were not in the queue before.
export async function findInQueue(prepared: PreparedMessage): Promise<QueueCheck> {
  const { access, signId, hours, queue, pages } = prepared;
  const knownIds: Set<number> = new Set(queue.map((message: QueuedMessage) => message.queueId));
  const added: QueuedMessage[] = readQueue(await openSign(access, signId, newPageId())).filter((message: QueuedMessage) =>
    !knownIds.has(message.queueId) && message.validFrom.startsWith(`${hours.day}T${hours.start}`) && message.validTo.startsWith(`${hours.day}T${hours.end}`));
  const same: QueuedMessage | undefined = added.find((message: QueuedMessage) => message.priority === MESSAGE_PRIORITY && isSameText(message.pages, pages));
  if (same) return { state: "queued", message: same };
  return added.length ? { state: "different", message: added[0] } : { state: "missing", message: null };
}
