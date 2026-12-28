// One-time announcement: CGM Conector was approved and is in Microsoft Edge Add-ons. App.tsx shows it once per
// browser (settings.hasSeenStoreAnnouncement), not to a copy already installed from the store. Built on the same
// .dialog card as NameDialog.tsx, but fixed and centred in the window, with the extension's own icon and a short
// burst of confetti (confetti.ts) on a canvas behind the card (styles: .store-dialog* in src/styles/theme.css).

import { useEffect, useRef, type ReactElement } from "react";
import { startConfetti } from "./confetti";
import { CONNECTOR_STORE_URL } from "../connector/extensionConnector";
// The same 128 px icon the extension shows in the browser toolbar (extension/icons/).
import connectorIconUrl from "../../extension/icons/icon-128.png";

interface ConnectorStoreDialogProps {
  // True when some copy is already installed (by hand or of unknown origin): adds the step to remove it first.
  hasOtherCopy: boolean;
  onClose: () => void;
}

export function ConnectorStoreDialog({ hasOtherCopy, onClose }: ConnectorStoreDialogProps): ReactElement {
  const canvasReference = useRef<HTMLCanvasElement>(null);
  // One burst when the dialog opens.
  useEffect(() => (canvasReference.current ? startConfetti(canvasReference.current) : undefined), []);

  return (
    <div className="dialog-backdrop store-dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="store-dialog-title">
      <canvas ref={canvasReference} className="store-dialog-confetti" aria-hidden="true" />
      <div className="dialog store-dialog with-brackets">
        <img className="store-dialog-icon" src={connectorIconUrl} alt="" width={88} height={88} />
        <div className="eyebrow">Novedad</div>
        <h2 id="store-dialog-title" className="split-title">
          CGM Conector, <em>oficial.</em>
        </h2>
        <p>
          Me alegra mucho contarles que la extensión oficial fue aprobada y ya está disponible en la tienda de Microsoft Edge. Instalala para aprovechar
          herramientas más completas y un mejor monitoreo: Vía pública, controladores Omnia.
        </p>
        {hasOtherCopy && (
          <p className="small muted">Si la tenías instalada a mano, quitala primero en <b>edge://extensions</b> para no tener dos copias.</p>
        )}
        <div className="button-row">
          <button type="button" className="button" onClick={onClose}>Ahora no</button>
          <a className="button primary with-brackets" href={CONNECTOR_STORE_URL} target="_blank" rel="noopener noreferrer" onClick={onClose}>
            Ir a la tienda <span className="arrow">→</span>
          </a>
        </div>
      </div>
    </div>
  );
}
