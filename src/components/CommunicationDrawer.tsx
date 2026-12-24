// Right drawer of the "Reporte de comunicación" tile in the sidebar's "Herramientas" section
// (src/components/Sidebar.tsx). It only frames CommunicationReport.tsx. App.tsx keeps it mounted, so the last
// report is still there when the drawer is closed and opened again.

import type { ReactElement } from "react";
import { Icon } from "../icons";
import { CommunicationReport } from "./CommunicationReport";

interface CommunicationDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onNotify: (message: string, isOk: boolean) => void;
}

export function CommunicationDrawer({ isOpen, onClose, onNotify }: CommunicationDrawerProps): ReactElement {
  return (
    <aside className={`side-panel right travel-panel ${isOpen ? "" : "is-hidden"}`} aria-label="Reporte de comunicación" aria-hidden={!isOpen}>
      <header className="panel-header">
        <div className="grow">
          <div className="eyebrow">Acyclica · cada 1 min</div>
          <h2 className="split-title">
            Reporte de comunicación. <em>Últimos 10 minutos.</em>
          </h2>
        </div>
        <button className="icon-button" onClick={onClose} title="Cerrar" aria-label="Cerrar reporte de comunicación" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>
      <div className="travel-tab-body">
        <CommunicationReport isOpen={isOpen} onNotify={onNotify} />
      </div>
    </aside>
  );
}
