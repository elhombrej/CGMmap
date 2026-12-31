// "Modo automático" in "Para publicar" (src/components/PublishList.tsx), only in the admin site: the switch, the next update,
// and what each update of today would have put on the signs. useAutoSend.ts does the work.

import type { ReactElement } from "react";
import { ToggleRow } from "../../components/AlertsDrawer";
import { montevideoToday } from "../../travelTimes/timeWindow";
import { ManualSendPanel } from "./ManualSendPanel";
import type { SignMessage } from "./signMessages";
import { useAutoSend, type AutoSend, type Rehearsal } from "./useAutoSend";

interface AutoSendPanelProps {
  onNotify: (message: string, isOk: boolean) => void;
}

function stateText({ isOn, errorMessage, nextUpdate }: AutoSend): string {
  if (errorMessage) return errorMessage;
  if (isOn === null) return "Cargando…";
  if (!isOn) return "Apagado.";
  const dayText: string = nextUpdate.day === montevideoToday() ? "" : `del ${nextUpdate.day.slice(8)}/${nextUpdate.day.slice(5, 7)} `;
  return `Prendido. El próximo ensayo ${dayText}es el de las ${nextUpdate.slot}; se prepara 3 minutos antes, con esta página abierta.`;
}

export default function AutoSendPanel({ onNotify }: AutoSendPanelProps): ReactElement {
  const autoSend: AutoSend = useAutoSend(onNotify);
  const { isOn, errorMessage, isSaving, rehearsals, setIsOn } = autoSend;
  // A page left open overnight still holds yesterday's until the first update of the day.
  const todaysRehearsals: Rehearsal[] = rehearsals.filter((rehearsal: Rehearsal) => rehearsal.day === montevideoToday());
  return (
    <section className="publish-section auto-send">
      <fieldset disabled={isOn === null || isSaving}>
        <ToggleRow label="Modo automático (ensayo)" isChecked={isOn === true} onChange={(isChecked: boolean) => void setIsOn(isChecked)} />
      </fieldset>
      <p className="auto-send-warning">El modo automático todavía no envía nada a los carteles: solo muestra lo que enviaría, de lunes a viernes, cada 30 minutos de 16:30 a 20:00.</p>
      <div className={`status-line ${errorMessage ? "is-error" : isOn ? "is-ok" : ""}`} role="status">{stateText(autoSend)}</div>
      {todaysRehearsals.map((rehearsal: Rehearsal, rehearsalIndex: number) => (
        <details key={rehearsal.slot} open={rehearsalIndex === 0}>
          <summary>
            Ensayo de las {rehearsal.slot}
            {rehearsal.errorMessage && ` · ${rehearsal.errorMessage}`}
          </summary>
          <div className="publish-routes">
            {rehearsal.messages.map((message: SignMessage) => (
              <section key={message.signName} className={`publish-route ${message.problems.length ? "is-family-blocked" : ""}`}>
                <h3 className="publish-route-title">{message.signName}</h3>
                {message.pages.map((lines: string[], pageIndex: number) => (
                  <p key={pageIndex} className="auto-send-page">{lines.join("\n")}</p>
                ))}
                <p className={`small ${message.problems.length ? "auto-send-problem" : "muted"}`}>
                  {message.problems.length ? `No se enviaría. ${message.problems.join(" · ")}` : "Se enviaría"}
                </p>
              </section>
            ))}
          </div>
        </details>
      ))}
      {/* The server only answers the switch to the admin account, so nobody else gets to the form. */}
      {isOn !== null && <ManualSendPanel onNotify={onNotify} />}
    </section>
  );
}
