// The automatic mode of the road signs. The switch is kept by the server (apps-script/AutoSend.gs), the same for every
// computer. While it is on, this page prepares each update three minutes before its time (updateTimes.ts), with the drawer
// closed too, and keeps what it would have sent today. It is a REHEARSAL: nothing is sent to Omnia from here.

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { TravelTimeTable } from "../../../shared/types";
import { fetchApiText, postApiJson } from "../../api";
import { startBackgroundTimer } from "../../backgroundTimer";
import { loadHistoryInUse, type HistoryInUse } from "../../travelTimes/publishReferenceStore";
import { calculateAllRoutes } from "../../travelTimes/publishDay";
import { montevideoToday } from "../../travelTimes/timeWindow";
import { prepareSignMessages, type SignMessage } from "./signMessages";
import { nextSignUpdate, type SignUpdate } from "./updateTimes";

const REHEARSALS_STORAGE_KEY: string = "cgm-map-admin-sign-rehearsals";
// How often the switch is read again, in case another administrator changed it.
const SWITCH_POLL_MILLISECONDS: number = 60000;
// Wait before trying again a preparation that failed, while its time has not come.
const RETRY_MILLISECONDS: number = 45000;

// What one update would have sent.
export interface Rehearsal {
  day: string;
  slot: string;
  preparedAt: number;
  messages: SignMessage[];
  // Why nothing could be prepared; empty when it was.
  errorMessage: string;
}

export interface AutoSend {
  // Null until the server answers.
  isOn: boolean | null;
  errorMessage: string;
  isSaving: boolean;
  nextUpdate: SignUpdate;
  // Today's, newest first.
  rehearsals: Rehearsal[];
  setIsOn: (isOn: boolean) => Promise<void>;
}

interface SwitchAnswer {
  isOn?: boolean;
  error?: string;
}

function readTodaysRehearsals(): Rehearsal[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(REHEARSALS_STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? (stored as Rehearsal[]).filter((rehearsal: Rehearsal) => rehearsal.day === montevideoToday()) : [];
  } catch {
    return [];
  }
}

async function requestSwitch(body: { action: string; isOn?: boolean }): Promise<boolean> {
  const answer: SwitchAnswer = await postApiJson<SwitchAnswer>(body);
  if (typeof answer.isOn !== "boolean") throw new Error(answer.error || "El servidor no respondió como se esperaba.");
  return answer.isOn;
}

async function prepareUpdate(update: SignUpdate): Promise<SignMessage[]> {
  const [history, tableText]: [HistoryInUse, string] = await Promise.all([loadHistoryInUse(), fetchApiText("tt", { day: update.day, refresh: "1" }, 60000)]);
  const table: TravelTimeTable = JSON.parse(tableText);
  return prepareSignMessages(calculateAllRoutes(history.reference, table, update.day, "Vespertino"), table, update.slot, Date.now());
}

export function useAutoSend(onNotify: (message: string, isOk: boolean) => void): AutoSend {
  const [isOn, setIsOnState] = useState<boolean | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [nextUpdate, setNextUpdate] = useState<SignUpdate>(() => nextSignUpdate(Date.now()));
  const [rehearsals, setRehearsals] = useState<Rehearsal[]>(readTodaysRehearsals);

  // Counts the changes made here, so a reading that started before one cannot bring the old position back.
  const changeCountReference: MutableRefObject<number> = useRef<number>(0);

  const readSwitch = useCallback(async (): Promise<void> => {
    const changeCount: number = changeCountReference.current;
    try {
      const storedIsOn: boolean = await requestSwitch({ action: "adminAutoSend" });
      if (changeCount !== changeCountReference.current) return;
      setIsOnState(storedIsOn);
      setErrorMessage("");
    } catch (error) {
      console.warn("[Mapa CGM] modo automático:", error);
      setErrorMessage("No se pudo leer el modo automático del servidor.");
    }
  }, []);

  useEffect(() => {
    void readSwitch();
    const timer: number = window.setInterval(() => void readSwitch(), SWITCH_POLL_MILLISECONDS);
    return () => window.clearInterval(timer);
  }, [readSwitch]);

  // Moves on to the following update when the time of this one comes.
  useEffect(() => startBackgroundTimer(() => setNextUpdate(nextSignUpdate(Date.now())), Math.min(nextUpdate.startsAt - Date.now() + 500, 2 ** 31 - 1)), [nextUpdate]);

  const { day, slot, startsAt, preparesAt } = nextUpdate;
  useEffect(() => {
    if (!isOn) return;
    let isCancelled: boolean = false;
    let cancelTimer: () => void = () => undefined;

    const keep = (messages: SignMessage[], failure: string): void => {
      const rehearsal: Rehearsal = { day, slot, preparedAt: Date.now(), messages, errorMessage: failure };
      // Another tab may have written since this one read, so the stored list is the one that counts.
      const updated: Rehearsal[] = [rehearsal, ...readTodaysRehearsals().filter((other: Rehearsal) => other.slot !== slot)];
      setRehearsals(updated);
      try {
        localStorage.setItem(REHEARSALS_STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // Storage blocked: the list lasts until the page reloads.
      }
    };

    const prepare = async (): Promise<void> => {
      // A computer that was asleep wakes up with the time already gone: that update is lost, never prepared late.
      if (isCancelled || Date.now() >= startsAt) return;
      try {
        // The switch is asked again right before, so turning it off on another computer counts at once.
        if (!(await requestSwitch({ action: "adminAutoSend" }))) {
          if (!isCancelled) setIsOnState(false);
          return;
        }
        const messages: SignMessage[] = await prepareUpdate(nextUpdate);
        if (isCancelled || Date.now() >= startsAt) return;
        keep(messages, "");
        const skippedCount: number = messages.filter((message: SignMessage) => message.problems.length > 0).length;
        onNotify(`Ensayo de las ${slot}: ${messages.length - skippedCount} de ${messages.length} carteles se enviarían`, skippedCount === 0);
      } catch (error) {
        console.warn("[Mapa CGM] ensayo de los carteles:", error);
        if (isCancelled) return;
        keep([], "No se pudieron cargar los tiempos.");
        cancelTimer = startBackgroundTimer(() => void prepare(), RETRY_MILLISECONDS);
      }
    };

    const isAlreadyPrepared: boolean = readTodaysRehearsals().some((rehearsal: Rehearsal) => rehearsal.day === day && rehearsal.slot === slot && !rehearsal.errorMessage);
    // The longest wait, a weekend, fits in a timer.
    if (!isAlreadyPrepared) cancelTimer = startBackgroundTimer(() => void prepare(), Math.max(0, preparesAt - Date.now()));
    return () => {
      isCancelled = true;
      cancelTimer();
    };
    // `nextUpdate` changes with these values; onNotify is stable enough and must not restart the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOn, day, slot, startsAt, preparesAt]);

  const setIsOn = async (wanted: boolean): Promise<void> => {
    setIsSaving(true);
    changeCountReference.current++;
    try {
      setIsOnState(await requestSwitch({ action: "adminSetAutoSend", isOn: wanted }));
      setErrorMessage("");
    } catch (error) {
      console.warn("[Mapa CGM] modo automático:", error);
      onNotify("No se pudo cambiar el modo automático.", false);
    } finally {
      changeCountReference.current++;
      setIsSaving(false);
    }
  };

  return { isOn, errorMessage, isSaving, nextUpdate, rehearsals, setIsOn };
}
