// "CGM Conector" in the left sidebar (src/components/Sidebar.tsx): whether the browser extension is installed,
// and how to install or update it. The extension is what lets the map read the intranet, which today feeds
// "Vía pública" and "Controladores Omnia" (src/connector/extensionConnector.ts). When the installed copy is older
// than the package the site serves, App.tsx also shows a toast that opens this section.

import type { ReactElement } from "react";
import { CONNECTOR_DOWNLOAD_URL, LATEST_CONNECTOR_VERSION, connectorState, connectorVersion, type ConnectorState } from "../connector/extensionConnector";
import { Icon } from "../icons";

export function ConnectorSection(): ReactElement {
  // Read on every render: content.js marks the page before the app starts, so this is stable.
  const state: ConnectorState = connectorState();
  const installedVersion: string | null = connectorVersion();
  if (state === "current") {
    return (
      <div className="connector-line small muted">
        <Icon name="check" size={14} /> CGM Conector {installedVersion} conectado
      </div>
    );
  }
  const isUpdate: boolean = state === "outdated";
  return (
    <div className="connector-box">
      <strong>{isUpdate ? `Hay una versión nueva del CGM Conector (${LATEST_CONNECTOR_VERSION})` : "Falta la extensión CGM Conector"}</strong>
      <p className="small">
        {isUpdate
          ? `Tenés la ${installedVersion}. Hay que descargar el paquete de nuevo para que Vía pública y los controladores Omnia sigan funcionando:`
          : "Deja al mapa leer la intranet: Vía pública y controladores Omnia. Se instala una sola vez en Edge o Chrome:"}
      </p>
      <ol className="connector-steps small">
        {isUpdate ? (
          <>
            <li>Descargá el archivo y descomprimilo encima de la carpeta de la versión anterior (reemplazá los archivos).</li>
            <li>Abrí <b>edge://extensions</b> (o chrome://extensions) y tocá <b>Recargar</b> en CGM Conector.</li>
            <li>Recargá el mapa.</li>
          </>
        ) : (
          <>
            <li>Descargá el archivo y descomprimilo en una carpeta que no vayas a borrar.</li>
            <li>Abrí <b>edge://extensions</b> (o chrome://extensions) y activá <b>Modo de desarrollador</b>.</li>
            <li>Tocá <b>Cargar desempaquetada</b>, elegí la carpeta y recargá el mapa.</li>
          </>
        )}
      </ol>
      <a className="button primary with-brackets" href={CONNECTOR_DOWNLOAD_URL} download>
        Descargar CGM Conector {LATEST_CONNECTOR_VERSION} <span className="arrow">→</span>
      </a>
    </div>
  );
}
