// Whether it is report time now (isReportTime in reportContent.ts), followed with the clock so that "Agregar al reporte"
// (AddToReportButton.tsx) leaves an open detail at 18:00 by itself.

import { useEffect, useState } from "react";
import { isReportTime } from "./reportContent";

const CLOCK_MILLISECONDS: number = 15000;

export function useIsReportTime(): boolean {
  const [isTime, setIsTime] = useState<boolean>(() => isReportTime(Date.now()));
  useEffect(() => {
    const timer: number = window.setInterval(() => setIsTime(isReportTime(Date.now())), CLOCK_MILLISECONDS);
    return () => window.clearInterval(timer);
  }, []);
  return isTime;
}
