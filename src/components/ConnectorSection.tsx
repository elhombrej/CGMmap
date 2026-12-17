// "CGM Conector" in the left sidebar (src/components/Sidebar.tsx): whether the browser extension is installed,
// whether it came from the store, with the link to its page in Microsoft Edge Add-ons. The
// extension is what lets the map read the intranet, which today feeds "Vía pública" and "Controladores Omnia"
// (src/connector/extensionConnector.ts). When the installed copy is too old, App.tsx also shows a toast that opens
// this section.

import type { ReactElement } from "react";
import { CONNECTOR_STORE_URL, MINIMUM_CONNECTOR_VERSION, connectorSource, connectorState, connectorVersion, type ConnectorSource, type ConnectorState } from "../connector/extensionConnector";
import { Icon } from "../icons";

// The button that opens the extension's store page in a new tab.
function StoreButton({ label }: { label: string }): ReactElement {
  return (
    <a className="button primary with-brackets" href={CONNECTOR_STORE_URL} target="_blank" rel="noopener noreferrer">
      {label} <span className="arrow">→</span>
    </a>
  );
}

export function ConnectorSection(): ReactElement {
  // Read on every render: content.js marks the page before the app starts, so this is stable.
  const state: ConnectorState = connectorState();
  const source: ConnectorSource = connectorSource();
  const installedVersion: string | null = connectorVersion();

  if (state === "missing") {
    return (
      <div className="connector-box">
        <strong>Falta la extensión CGM Conector</strong>
        <p className="small">Deja al mapa leer la intranet: Vía pública, controladores y cámaras Omnia. Está en la tienda de extensiones de Edge.</p>
        <ol className="connector-steps small">
          <li>Abrí la tienda con el botón y tocá <b>Obtener</b>.</li>
          <li>Recargá el mapa.</li>
        </ol>
        <StoreButton label="Instalar CGM Conector" />
      </div>
    );
  }

  if (state === "outdated") {
    return (
      <div className="connector-box">
        <strong>Hay que actualizar el CGM Conector</strong>
        <p className="small">
          Tenés la {installedVersion} y el mapa necesita la {MINIMUM_CONNECTOR_VERSION} o más nueva para que Vía pública y los controladores Omnia sigan funcionando.
        </p>
        {source === "store" ? (
          <ol className="connector-steps small">
            <li>Abrí <b>edge://extensions</b> y tocá <b>Actualizar</b>.</li>
            <li>Recargá el mapa.</li>
          </ol>
        ) : (
          <ol className="connector-steps small">
            <li>Abrí <b>edge://extensions</b> y quitá el CGM Conector instalado a mano.</li>
            <li>Instalalo desde la tienda con el botón y recargá el mapa.</li>
          </ol>
        )}
        {source !== "store" && <StoreButton label="Abrir la tienda" />}
      </div>
    );
  }

  // Up to date. A copy loaded by hand never updates, so it is pointed to the store.
  return (
    <>
      <div className="connector-line small muted">
        <Icon name="check" size={14} /> CGM Conector {installedVersion} conectado
      </div>
      {source === "manual" && (
        <div className="connector-box">
          <p className="small">
            Esta copia se instaló a mano. Quitala en <b>edge://extensions</b> e instalá la de la tienda.
          </p>
          <StoreButton label="Abrir la tienda" />
        </div>
      )}
      {source === "unknown" && (
        <p className="small muted switch-note">
          Si la instalaste a mano (archivo descargado), cambiala por la de la{" "}
          <a className="text-link" href={CONNECTOR_STORE_URL} target="_blank" rel="noopener noreferrer">tienda de Edge</a>.
        </p>
      )}
    </>
  );
}
