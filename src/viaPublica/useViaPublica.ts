// Loads the "Actividad en vía pública" works while the layer switch is on, and again every five
// minutes, for the states and kind chosen in the drawer (src/components/ViaPublicaDrawer.tsx).
// src/App.tsx calls this hook once and passes the works to MapView (lines on the map) and to the drawer
// (the list and the status line). The fetch itself goes through the CGM Conector extension (see
// fetchViaPublica in src/viaPublica/viaPublica.ts).

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchViaPublica, mergeWorks, type ViaPublicaState, type ViaPublicaWork } from "./viaPublica";

const REFRESH_MILLISECONDS: number = 5 * 60 * 1000;

export interface ViaPublicaData {
  works: ViaPublicaWork[];
  isLoading: boolean;
  // The last failure, or "" after a success.
  errorMessage: string;
  // When the shown works were loaded (null before the first time).
  loadedAt: number | null;
  reload: () => void;
}

export function useViaPublica(isEnabled: boolean, states: ViaPublicaState[], kindCode: string): ViaPublicaData {
  const [works, setWorks] = useState<ViaPublicaWork[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [reloadCounter, setReloadCounter] = useState<number>(0);
  const abortControllerReference = useRef<AbortController | null>(null);
  // The states as a stable string, so a new array with the same states does not trigger a reload.
  const statesKey: string = [...states].sort().join(",");

  // Fetches every chosen state in parallel and merges them. A newer load cancels an older one still running.
  useEffect(() => {
    if (!isEnabled) return;
    const chosenStates: ViaPublicaState[] = statesKey ? (statesKey.split(",") as ViaPublicaState[]) : [];
    if (!chosenStates.length) {
      setWorks([]);
      setErrorMessage("");
      return;
    }
    const abortController: AbortController = new AbortController();
    abortControllerReference.current?.abort();
    abortControllerReference.current = abortController;
    setIsLoading(true);
    Promise.all(chosenStates.map((state: ViaPublicaState) => fetchViaPublica(state, kindCode, abortController.signal)))
      .then((lists: ViaPublicaWork[][]) => {
        setWorks(mergeWorks(lists));
        setLoadedAt(Date.now());
        setErrorMessage("");
      })
      .catch((error: unknown) => {
        if (abortController.signal.aborted) return;
        // Keep the last works on screen; only the status line changes.
        setErrorMessage(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (abortControllerReference.current === abortController) setIsLoading(false);
      });
    const timer: number = window.setTimeout(() => setReloadCounter((previous: number) => previous + 1), REFRESH_MILLISECONDS);
    return () => {
      window.clearTimeout(timer);
      abortController.abort();
    };
  }, [isEnabled, statesKey, kindCode, reloadCounter]);

  const reload = useCallback((): void => setReloadCounter((previous: number) => previous + 1), []);

  return { works: isEnabled ? works : [], isLoading, errorMessage, loadedAt, reload };
}
