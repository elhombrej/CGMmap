// One-time message that asks the operators to mark the incidents that are no longer there. App.tsx shows
// it once per browser (settings.keepTrafficUpdatedSeenAt), never in the same visit as the OTTO announcement
// (OttoUpdateDialog.tsx). The button it talks about is in the detail of an accident, a stopped vehicle or a Waze report of a traffic light. Built on the
// same .dialog card as NameDialog.tsx (style: .keep-traffic-updated-icon in src/styles/theme.css).

import type { ReactElement } from "react";
import { Icon } from "../icons";

interface KeepTrafficUpdatedDialogProps {
  onClose: () => void;
}

export function KeepTrafficUpdatedDialog({ onClose }: KeepTrafficUpdatedDialogProps): ReactElement {
  return (
    <div className="dialog-backdrop version-changes-backdrop" role="dialog" aria-modal="true" aria-labelledby="keep-traffic-updated-title">
      <div className="dialog with-brackets">
        <span className="keep-traffic-updated-icon"><Icon name="check" size={28} strokeWidth={2.5} /></span>
        <h2 id="keep-traffic-updated-title" className="split-title">Mantené el tránsito actualizado</h2>
        <p>
          Cuando un siniestro o un vehículo detenido ya no esté, abrilo en el mapa y tocá <b>“Marcar como retirado”</b> en Detalle.
          Queda marcado para todos y sale del reporte. En los semáforos de Waze, tocá <b>“Ya funciona”</b>.
        </p>
        <button type="button" className="button primary with-brackets" onClick={onClose} autoFocus>Entendido</button>
      </div>
    </div>
  );
}
