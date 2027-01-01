// Drawer of the "Reporte de comunicación" tile in the sidebar's "Herramientas" section (src/components/Sidebar.tsx).
// Two tabs: "Documento" (ReportDocument.tsx), the "Reporte de tránsito" that is delivered at 16:45 and 17:30, and
// "Tiempos" (CommunicationReport.tsx), the travel times of the last 10 minutes. It always opens on "Documento". App.tsx keeps it mounted, so
// both are still there when the drawer is closed and opened again.
//
// Its left edge can be dragged. Among the right drawers it goes beside the bus cameras, to the left of the ones with a
// fixed width (theme.css, .report-panel).

import { useEffect, useState, type ReactElement } from "react";
import type { ControllerMarkHistory, ControllerMarks, WazeLineFeature } from "../../shared/types";
import type { OmniaController } from "../controllers/useControllerStatus";
import type { DayReport } from "../dayReport/useDayReport";
import { Icon } from "../icons";
import type { TrafficLightGroup } from "../trafficLights/useTrafficLightReports";
import { CommunicationReport } from "./CommunicationReport";
import { DrawerResizeHandle } from "./DrawerResizeHandle";
import { ReportDocument } from "./ReportDocument";

// The same number limits the width in theme.css.
const MINIMUM_DRAWER_WIDTH: number = 420;

type ReportTab = "times" | "document";

interface CommunicationDrawerProps {
  isOpen: boolean;
  width: number;
  onChangeWidth: (width: number) => void;
  dayReport: DayReport;
  controllers: OmniaController[];
  controllerMarks: ControllerMarks;
  controllerMarkHistory: ControllerMarkHistory;
  trafficLightGroups: TrafficLightGroup[];
  incidentEnds: Map<string, number | null>;
  jams: WazeLineFeature[];
  onClose: () => void;
  onNotify: (message: string, isOk: boolean) => void;
}

export function CommunicationDrawer(props: CommunicationDrawerProps): ReactElement {
  const { isOpen, onNotify } = props;
  const [activeTab, setActiveTab] = useState<ReportTab>("document");
  useEffect(() => {
    if (isOpen) setActiveTab("document");
  }, [isOpen]);
  const renderTab = (tab: ReportTab, label: string): ReactElement => (
    <button type="button" role="tab" aria-selected={activeTab === tab} className={activeTab === tab ? "is-on" : ""} onClick={() => setActiveTab(tab)}>
      {label}
    </button>
  );
  return (
    <aside className={`side-panel right report-panel ${isOpen ? "" : "is-hidden"}`} aria-label="Reporte de comunicación" aria-hidden={!isOpen}>
      <DrawerResizeHandle width={props.width} widthVariable="--report-drawer-width" minimumWidth={MINIMUM_DRAWER_WIDTH} onChangeWidth={props.onChangeWidth} />
      <header className="panel-header">
        <div className="grow">
          <div className="eyebrow">{activeTab === "times" ? "Acyclica · cada 1 min" : "Entregas · 16:45 y 17:30"}</div>
          <h2 className="split-title">
            Reporte de comunicación. <em>{activeTab === "times" ? "Últimos 10 minutos." : "Reporte de tránsito."}</em>
          </h2>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Cerrar" aria-label="Cerrar reporte de comunicación" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>
      <div className="travel-tabs segmented" role="tablist" aria-label="Vista del reporte de comunicación">
        {renderTab("document", "Documento")}
        {renderTab("times", "Tiempos")}
      </div>
      {/* Both tabs stay mounted so switching keeps their results; the hidden one is just not shown. */}
      <div className="travel-tab-body" hidden={activeTab !== "times"}>
        <CommunicationReport isOpen={isOpen && activeTab === "times"} onNotify={onNotify} />
      </div>
      <div className="travel-tab-body" hidden={activeTab !== "document"}>
        <ReportDocument
          isShown={isOpen && activeTab === "document"}
          dayReport={props.dayReport}
          controllers={props.controllers}
          controllerMarks={props.controllerMarks}
          controllerMarkHistory={props.controllerMarkHistory}
          trafficLightGroups={props.trafficLightGroups}
          incidentEnds={props.incidentEnds}
          jams={props.jams}
          onNotify={onNotify}
        />
      </div>
    </aside>
  );
}
