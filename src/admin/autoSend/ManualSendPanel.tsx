// "Enviar a mano" in the admin site: one sign's message, sent for real to Omnia by an administrator (omniaSigns.ts).
//
// Two clicks on purpose. "Preparar" writes the text in Omnia's editor and shows it as Omnia holds it, with the sign and the
// hours; only "Enviar a Omnia" puts it in the sign's queue. Changing anything in between goes back to the first step.

import { useEffect, useRef, useState, type MutableRefObject, type ReactElement } from "react";
import type { TravelTimeTable } from "../../../shared/types";
import { fetchApiText } from "../../api";
import type { PublishedValue } from "../../travelTimes/publishCalculator";
import { calculateAllRoutes, isBlockedValue, type PublishResult, type RouteResult } from "../../travelTimes/publishDay";
import { loadHistoryInUse, type HistoryInUse } from "../../travelTimes/publishReferenceStore";
import { routeLabel } from "../../travelTimes/shifts";
import { MONTEVIDEO_OFFSET_MILLISECONDS, montevideoToday } from "../../travelTimes/timeWindow";
import { findInQueue, MESSAGE_PRIORITY, prepareMessage, sendPrepared, type MessageHours, type PreparedMessage, type QueueCheck, type QueuedMessage } from "./omniaSigns";
import { fillTemplate, prepareSignMessages, SIGN_TEMPLATES, templateRoutes, type SignMessage, type SignTemplate } from "./signMessages";

const MINUTE: number = 60000;
const HALF_HOUR: number = 30 * MINUTE;
// Leaves time to delete the message in Omnia before the road shows it.
const MINIMUM_NOTICE_MILLISECONDS: number = 10 * MINUTE;
const MAXIMUM_DURATION_MILLISECONDS: number = 2 * 60 * MINUTE;
// After this, a prepared message has to be prepared again, with the queue and the minutes of the moment.
const PREPARED_LIFE_MILLISECONDS: number = 10 * MINUTE;
// The queue does not show a new message at once: it is read again after each of these waits.
const QUEUE_CHECK_WAITS: number[] = [2000, 5000, 10000, 15000];

// Signs whose number in Omnia is known.
const SENDABLE_TEMPLATES: SignTemplate[] = SIGN_TEMPLATES.filter((template: SignTemplate) => template.omnia !== null);

interface LoadedMinutes {
  // The quarter hour the minutes are for.
  slot: string;
  minutesByRoute: Record<string, PublishedValue>;
  messages: SignMessage[];
}

type Step =
  | { name: "form"; errorMessage: string }
  | { name: "working"; text: string }
  | { name: "prepared"; prepared: PreparedMessage }
  | { name: "sent"; prepared: PreparedMessage; sendError: string; check: QueueCheck | null; checkError: string };

function clockTime(timestamp: number): string {
  return new Date(timestamp + MONTEVIDEO_OFFSET_MILLISECONDS).toISOString().slice(11, 16);
}

function timestampOf(day: string, time: string): number {
  return Date.parse(`${day}T${time}:00Z`) - MONTEVIDEO_OFFSET_MILLISECONDS;
}

// The first half hour that is at least 30 minutes away, for half an hour.
function defaultHours(): MessageHours {
  const start: number = Math.ceil((Date.now() + HALF_HOUR) / HALF_HOUR) * HALF_HOUR;
  const day: string = montevideoToday(start);
  const isEndNextDay: boolean = montevideoToday(start + HALF_HOUR) !== day;
  return { day, start: clockTime(start), end: isEndNextDay ? "23:59" : clockTime(start + HALF_HOUR) };
}

// Why these hours cannot be used; empty when they can.
function hoursProblem({ day, start, end }: MessageHours): string {
  const startsAt: number = timestampOf(day, start);
  const endsAt: number = timestampOf(day, end);
  if (Number.isNaN(startsAt) || Number.isNaN(endsAt)) return "Completá el día y las horas.";
  if (startsAt - Date.now() < MINIMUM_NOTICE_MILLISECONDS) return "El inicio tiene que ser al menos 10 minutos después de ahora, para poder borrarlo antes en Omnia.";
  if (endsAt <= startsAt) return "El fin tiene que ser después del inicio.";
  if (endsAt - startsAt > MAXIMUM_DURATION_MILLISECONDS) return "El mensaje puede durar 2 horas como máximo.";
  return "";
}

async function loadMinutes(): Promise<LoadedMinutes> {
  const day: string = montevideoToday();
  const [history, tableText]: [HistoryInUse, string] = await Promise.all([loadHistoryInUse(), fetchApiText("tt", { day }, 60000)]);
  const table: TravelTimeTable = JSON.parse(tableText);
  const result: PublishResult = calculateAllRoutes(history.reference, table, day, "Vespertino");
  const slot: string = result.shiftSlots[result.focusSlotIndex];
  const minutesByRoute: Record<string, PublishedValue> = {};
  result.routeResults.forEach(({ route, rows }: RouteResult) => (minutesByRoute[route.routeCode] = rows[result.focusSlotIndex]?.published ?? null));
  return { slot, minutesByRoute, messages: prepareSignMessages(result, table, slot, Date.now()) };
}

function errorText(error: unknown): string {
  const text: string = error instanceof Error ? error.message : String(error);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function MessagePages({ pages }: { pages: string[][] }): ReactElement {
  return <>{pages.map((lines: string[], pageIndex: number) => <p key={pageIndex} className="auto-send-page">{lines.join("\n")}</p>)}</>;
}

function hoursText({ day, start, end }: MessageHours): string {
  return `${day.split("-").reverse().join("/")}, de ${start} a ${end}`;
}

export function ManualSendPanel({ onNotify }: { onNotify: (message: string, isOk: boolean) => void }): ReactElement {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [template, setTemplate] = useState<SignTemplate>(SENDABLE_TEMPLATES[0]);
  const [hours, setHours] = useState<MessageHours>(defaultHours);
  const [loaded, setLoaded] = useState<LoadedMinutes | null>(null);
  const [minutesError, setMinutesError] = useState<string>("");
  // What the administrator typed over the calculated minutes, by route.
  const [typedMinutes, setTypedMinutes] = useState<Record<string, string>>({});
  const [step, setStep] = useState<Step>({ name: "form", errorMessage: "" });
  // The state arrives one render late, and a double click must not send twice.
  const isBusyReference: MutableRefObject<boolean> = useRef<boolean>(false);

  const isWorking: boolean = step.name === "working";
  const routes: string[] = templateRoutes(template);
  const blockedRoutes: string[] = routes.filter((route: string) => isBlockedValue(loaded?.minutesByRoute[route] ?? null));
  const doubts: string[] = (loaded?.messages.find((message: SignMessage) => message.signName === template.name)?.problems ?? []).filter((problem: string) => !problem.endsWith("No publicar"));
  const minutesOf = (route: string): string => {
    const calculated: PublishedValue = loaded?.minutesByRoute[route] ?? null;
    return typedMinutes[route] ?? (typeof calculated === "number" ? String(calculated) : "");
  };
  const pages: string[][] = fillTemplate(template, (field: string) => (field === "hora" ? hours.start : minutesOf(field) || "XX"));

  // Any change means that what Omnia holds is no longer what would be sent.
  const backToForm = (): void => setStep({ name: "form", errorMessage: "" });

  const reloadMinutes = async (): Promise<void> => {
    setMinutesError("");
    setLoaded(null);
    setTypedMinutes({});
    backToForm();
    try {
      setLoaded(await loadMinutes());
    } catch (error) {
      console.warn("[Mapa CGM] enviar a mano:", error);
      setMinutesError("No se pudieron cargar los tiempos.");
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setHours(defaultHours());
    void reloadMinutes();
    // Only when it is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const prepare = async (): Promise<void> => {
    if (isBusyReference.current) return;
    const problem: string = !loaded
      ? "Esperá a que se carguen los tiempos."
      : blockedRoutes.length
        ? "Este cartel no se publica en esta media hora."
        : routes.some((route: string) => !/^[1-9]\d{0,2}$/.test(minutesOf(route)))
          ? "Completá los minutos de todas las rutas."
          : hoursProblem(hours);
    if (problem) return setStep({ name: "form", errorMessage: problem });
    isBusyReference.current = true;
    try {
      setStep({ name: "prepared", prepared: await prepareMessage(template, pages, hours, (text: string) => setStep({ name: "working", text })) });
    } catch (error) {
      console.warn("[Mapa CGM] enviar a mano:", error);
      setStep({ name: "form", errorMessage: errorText(error) });
    } finally {
      isBusyReference.current = false;
    }
  };

  // Reads the queue until the message shows up. Also after a failed send, because Omnia may have saved it anyway.
  const check = async (prepared: PreparedMessage, sendError: string, waits: number[]): Promise<void> => {
    let result: QueueCheck | null = null;
    let checkError: string = "";
    for (const wait of waits) {
      setStep({ name: "working", text: "Buscando el mensaje en la cola del cartel…" });
      await new Promise<void>((resolve) => window.setTimeout(resolve, wait));
      try {
        result = await findInQueue(prepared);
        checkError = "";
        if (result.state !== "missing") break;
      } catch (error) {
        checkError = errorText(error);
      }
    }
    setStep({ name: "sent", prepared, sendError, check: result, checkError });
    onNotify(result?.state === "queued" ? `Mensaje en la cola de ${prepared.omniaSignName}` : "Revisá el resultado del envío", result?.state === "queued");
  };

  const send = async (prepared: PreparedMessage): Promise<void> => {
    if (isBusyReference.current) return;
    const problem: string = Date.now() - prepared.preparedAt > PREPARED_LIFE_MILLISECONDS ? "Pasaron más de 10 minutos: prepará el mensaje de nuevo." : hoursProblem(prepared.hours);
    if (problem) return setStep({ name: "form", errorMessage: problem });
    isBusyReference.current = true;
    try {
      setStep({ name: "working", text: "Enviando a Omnia…" });
      let sendError: string = "";
      try {
        await sendPrepared(prepared);
      } catch (error) {
        console.warn("[Mapa CGM] enviar a mano:", error);
        sendError = errorText(error);
      }
      await check(prepared, sendError, QUEUE_CHECK_WAITS);
    } finally {
      isBusyReference.current = false;
    }
  };

  const checkAgain = async (prepared: PreparedMessage, sendError: string): Promise<void> => {
    if (isBusyReference.current) return;
    isBusyReference.current = true;
    try {
      await check(prepared, sendError, [0]);
    } finally {
      isBusyReference.current = false;
    }
  };

  // Other messages of the operators that share part of the hours.
  const overlapping = ({ queue, hours: { day, start, end } }: PreparedMessage): QueuedMessage[] =>
    queue.filter((message: QueuedMessage) => message.priority >= MESSAGE_PRIORITY && message.validFrom < `${day}T${end}` && message.validTo > `${day}T${start}`);

  return (
    <details className="manual-send" open={isOpen} onToggle={(toggleEvent) => setIsOpen(toggleEvent.currentTarget.open)}>
      <summary>Enviar a mano</summary>
      <p className="auto-send-warning">Esto sí envía a Omnia. El cartel muestra el mensaje a la hora de inicio, salvo que lo borres antes en Omnia.</p>
      {(step.name === "form" || isWorking) && (
        <fieldset disabled={isWorking} className="manual-send-form">
          <label>
            Cartel
            <select className="text-input" value={template.name} onChange={(changeEvent) => {
              setTemplate(SENDABLE_TEMPLATES.find((candidate: SignTemplate) => candidate.name === changeEvent.target.value) ?? SENDABLE_TEMPLATES[0]);
              backToForm();
            }}>
              {SENDABLE_TEMPLATES.map(({ name }: SignTemplate) => <option key={name}>{name}</option>)}
            </select>
          </label>
          <div className="manual-send-row">
            {([["day", "Día", "date"], ["start", "Inicio", "time"], ["end", "Fin", "time"]] as const).map(([field, label, type]) => (
              <label key={field}>
                {label}
                <input className="text-input" type={type} value={hours[field]} onChange={(changeEvent) => {
                  setHours({ ...hours, [field]: changeEvent.target.value });
                  backToForm();
                }} />
              </label>
            ))}
          </div>
          <div className="manual-send-row">
            {routes.map((route: string) => (
              <label key={route}>
                {routeLabel(route)}
                <input className="text-input" inputMode="numeric" maxLength={3} disabled={!loaded || blockedRoutes.length > 0} value={blockedRoutes.includes(route) ? "No publicar" : minutesOf(route)} onChange={(changeEvent) => {
                  setTypedMinutes({ ...typedMinutes, [route]: changeEvent.target.value.replace(/\D/g, "") });
                  backToForm();
                }} />
              </label>
            ))}
          </div>
          <p className={`small ${minutesError ? "auto-send-problem" : "muted"}`}>
            {minutesError || (loaded ? `Minutos calculados para las ${loaded.slot}. Podés cambiarlos.` : "Cargando los tiempos…")}{" "}
            <button type="button" className="text-link" onClick={() => void reloadMinutes()}>Actualizar</button>
          </p>
          {blockedRoutes.length > 0 && <p className="small auto-send-problem">{blockedRoutes.map(routeLabel).join(", ")}: No publicar. No se envía nada de este cartel en esta media hora; los otros sí se pueden enviar.</p>}
          {blockedRoutes.length === 0 && doubts.length > 0 && <p className="small auto-send-problem">Revisá los minutos: {doubts.join(" · ")}</p>}
          <MessagePages pages={pages} />
          <button type="button" className="button full" disabled={!loaded || blockedRoutes.length > 0} onClick={() => void prepare()}>Preparar</button>
        </fieldset>
      )}
      {step.name === "form" && step.errorMessage && <div className="status-line is-error" role="alert">{step.errorMessage}</div>}
      {step.name === "working" && <div className="status-line" role="status">{step.text}</div>}
      {step.name === "prepared" && (
        <div className="manual-send-confirm">
          <h3 className="publish-route-title">{template.name}</h3>
          <p className="small">En Omnia: «{step.prepared.omniaSignName}», cartel {step.prepared.signId}</p>
          <p><strong>{hoursText(step.prepared.hours)}</strong></p>
          <MessagePages pages={step.prepared.pages} />
          <p className="small muted">La cuenta de Omnia de este navegador (usuario n.º {step.prepared.access.omniaUserId}) puede enviar. El texto ya está escrito en Omnia, pero todavía no se envió.</p>
          {step.prepared.faultText && <p className="small auto-send-problem">Omnia marca una falla en este cartel: {step.prepared.faultText}</p>}
          {overlapping(step.prepared).map((message: QueuedMessage) => (
            <p key={message.queueId} className="small auto-send-problem">Ya hay un mensaje con prioridad {message.priority} de {message.validFrom.slice(11, 16)} a {message.validTo.slice(11, 16)}: {message.pages.flat().join(" / ")}</p>
          ))}
          <div className="button-row">
            <button type="button" className="button" onClick={backToForm}>Volver</button>
            <button type="button" className="button primary" onClick={() => void send(step.prepared)}>Enviar a Omnia</button>
          </div>
        </div>
      )}
      {step.name === "sent" && (
        <div className="manual-send-confirm" role="status">
          <h3 className="publish-route-title">{template.name}</h3>
          <p><strong>{hoursText(step.prepared.hours)}</strong></p>
          <p className={`small ${step.sendError ? "auto-send-problem" : ""}`}>{step.sendError ? `El envío falló: ${step.sendError}` : "Omnia recibió el envío sin errores."}</p>
          {step.check?.state === "queued" && <p className="small">Está en la cola del cartel (n.º {step.check.message?.queueId}), con el mismo texto y las mismas horas.</p>}
          {step.check?.state === "different" && <p className="small auto-send-problem">Hay un mensaje nuevo en esas horas, pero no es igual al enviado. Borralo en Omnia.</p>}
          {step.check?.state === "missing" && !step.checkError && <p className="small auto-send-problem">Todavía no aparece en la cola del cartel. No lo envíes de nuevo sin mirar antes en Omnia.</p>}
          {step.checkError && <p className="small auto-send-problem">No se pudo leer la cola: {step.checkError}. Miralo en Omnia.</p>}
          {step.check?.message && <MessagePages pages={step.check.message.pages} />}
          {step.check?.state !== "missing" && <p className="small"><strong>Si es una prueba, borralo en Omnia antes de las {step.prepared.hours.start}.</strong></p>}
          <div className="button-row">
            <button type="button" className="button" onClick={() => void checkAgain(step.prepared, step.sendError)}>Mirar la cola</button>
            <button type="button" className="button" onClick={backToForm}>Hacer otro</button>
          </div>
        </div>
      )}
    </details>
  );
}
