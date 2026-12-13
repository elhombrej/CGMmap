// Left sidebar: layer switches, which Waze reports count, the tiles that open the right drawers (travel times
// and "vía pública") and the view options. Every section folds with a click on its title; the folded ones are
// remembered per browser (settings.collapsedSections). Turning on the "Vía pública" switch also opens its
// drawer, where its options live. Search and the operator's name live in the top bar (src/components/TopBar.tsx).
// src/App.tsx renders this component and owns all the state it displays.

import { useState, type ReactElement, type ReactNode } from "react";
import type { TrafficLightReport } from "../trafficLights/useTrafficLightReports";
import type { UpdateSettings, UserSettings } from "../settings";
import type { BusSessionState } from "../buses/useBusSession";
import { BASE_MAPS, DEFAULT_BASE_MAP } from "../map/mapLayers";
import { WAZE_AREA_PRESETS, type WazeAreaPreset } from "../waze/wazeArea";
import { Icon } from "../icons";
import { ToggleRow } from "./AlertsDrawer";
import { ConnectorSection } from "./ConnectorSection";
import { OMNIA_LOGIN_URL } from "../controllers/useControllerStatus";
import { ALL_X_PRESETS, BLANK_POST_VALUES, publishOnX, type XPreset } from "../social/xPost";

export interface LoadStatus {
  message: string;
  isError: boolean;
}

interface SidebarProps {
  isOpen: boolean;
  settings: UserSettings;
  updateSettings: UpdateSettings;
  cameraCount: number;
  wazeAlertCount: number;
  cameraStatus: LoadStatus;
  wazeStatus: LoadStatus;
  sensorStatus: LoadStatus;
  sensorDownCount: number;
  // "Controladores Omnia" (useControllerStatus): status line and how many are not "On".
  controllerStatus: LoadStatus;
  controllerAlarmCount: number;
  trafficLightStatus: LoadStatus;
  trafficLightOpenCount: number;
  // Reports whose "Ubicación" could not be placed on the map (shown with a link to fix the cell).
  unplacedTrafficLightReports: TrafficLightReport[];
  busSession: BusSessionState;
  isTravelTimesOpen: boolean;
  onToggleTravelTimes: () => void;
  viaPublicaCount: number;
  isViaPublicaOpen: boolean;
  onSetViaPublicaLayer: (isChecked: boolean) => void;
  onToggleViaPublica: () => void;
  onClose: () => void;
  // Omnia refused the request because this browser has no Omnia session: the error line links to Omnia's sign-in.
  omniaNeedsLogin: boolean;
  // Short confirmation toasts (App.tsx notify), used by "Publicar en X".
  onNotify: (message: string, isSuccess: boolean) => void;
}

// Radius choices for the "Cerca de las cámaras" preset.
const CAMERA_RADIUS_OPTIONS: number[] = [300, 500, 800, 1200, 2000];
// Hours after which an accident or stopped vehicle stops counting as live (0 = never).
const STALE_HOURS_OPTIONS: number[] = [3, 6, 12, 24, 0];

interface FoldingSectionProps {
  sectionKey: string;
  title: string;
  settings: UserSettings;
  updateSettings: UpdateSettings;
  children: ReactNode;
}

// A sidebar section whose title folds and unfolds it. The state lives in the settings so it survives a reload.
function FoldingSection({ sectionKey, title, settings, updateSettings, children }: FoldingSectionProps): ReactElement {
  const isCollapsed: boolean = settings.collapsedSections.includes(sectionKey);
  const toggle = (): void =>
    updateSettings({
      collapsedSections: isCollapsed
        ? settings.collapsedSections.filter((key: string) => key !== sectionKey)
        : [...settings.collapsedSections, sectionKey],
    });
  return (
    <section className={`panel-section folding-section ${isCollapsed ? "is-collapsed" : ""}`}>
      <button type="button" className="section-toggle" onClick={toggle} aria-expanded={!isCollapsed}>
        <span className="eyebrow grow">{title}</span>
        <Icon name="chevron-down" size={16} className="section-chevron" />
      </button>
      {!isCollapsed && <div className="section-body">{children}</div>}
    </section>
  );
}

// "N reportes sin ubicar": the traffic-light reports whose typed place matched no corner. Folded by default;
// each line shows what was typed and links to its cell in the sheet so it can be corrected by hand.
function UnplacedTrafficLights({ reports }: { reports: TrafficLightReport[] }): ReactElement | null {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  if (!reports.length) return null;
  return (
    <div>
      <button type="button" className="unplaced-toggle" onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}>
        <Icon name="triangle-alert" size={14} />
        <span className="grow">{reports.length} reporte{reports.length === 1 ? "" : "s"} de semáforo sin ubicar</span>
        <Icon name="chevron-down" size={14} className={isOpen ? "" : "section-chevron"} />
      </button>
      {isOpen && (
        <ul className="unplaced-list">
          {reports.map((report: TrafficLightReport) => (
            <li key={report.key}>
              <strong>"{report.locationText || "(vacío)"}"</strong>
              {!report.place && <span className="muted">El servicio de direcciones no respondió; se vuelve a intentar cada 3 minutos, hasta 3 veces</span>}
              <span className="muted">
                {new Date(report.reportedAt).toLocaleString("es-UY", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Montevideo" })} · {report.reason || "Sin motivo"}
              </span>
              <a className="text-link" href={report.cellUrl} target="_blank" rel="noreferrer">Editar en la planilla (fila {report.row})</a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Sidebar(props: SidebarProps): ReactElement {
  const { settings, updateSettings, busSession } = props;
  const sectionProps = { settings, updateSettings };
  return (
    <aside className={`side-panel left ${props.isOpen ? "" : "is-hidden"}`} aria-label="Panel de capas" aria-hidden={!props.isOpen}>
      <header className="panel-header">
        <div className="grow">
          <h1 className="split-title">Capas y herramientas</h1>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Ocultar panel" aria-label="Ocultar panel" style={{ color: "inherit" }}>
          <Icon name="chevron-left" size={20} />
        </button>
      </header>

      <div className="panel-scroll">
        <FoldingSection sectionKey="layers" title="Capas" {...sectionProps}>
          <ToggleRow label="Cámaras" meta={String(props.cameraCount || "")} isChecked={settings.showCameras} onChange={(isChecked) => updateSettings({ showCameras: isChecked })} />
          <ToggleRow label="Waze" meta={String(props.wazeAlertCount || "")} isChecked={settings.showWaze} onChange={(isChecked) => updateSettings({ showWaze: isChecked })} />
          <ToggleRow
            label="Semáforos (reportes)"
            meta={props.trafficLightOpenCount ? String(props.trafficLightOpenCount) : ""}
            isChecked={settings.showTrafficLights}
            onChange={(isChecked) => updateSettings({ showTrafficLights: isChecked })}
          />
          <ToggleRow
            label="Todos los buses"
            meta={busSession.secondsLeft && busSession.showAllBuses ? `${busSession.allCount} · ${busSession.secondsLeft} s` : ""}
            isChecked={busSession.showAllBuses}
            onChange={busSession.setShowAllBuses}
          />
          <ToggleRow
            label="Vía pública"
            meta={settings.showViaPublica && props.viaPublicaCount ? String(props.viaPublicaCount) : ""}
            isChecked={settings.showViaPublica}
            onChange={props.onSetViaPublicaLayer}
          />
          <ToggleRow
            label="Sensores Acyclica"
            meta={props.sensorDownCount ? `${props.sensorDownCount} caído${props.sensorDownCount === 1 ? "" : "s"}` : ""}
            isChecked={settings.showSensors}
            onChange={(isChecked) => updateSettings({ showSensors: isChecked })}
          />
          <ToggleRow
            label="Controladores Omnia"
            meta={settings.watchControllers && props.controllerAlarmCount ? `${props.controllerAlarmCount} fuera de On` : ""}
            isChecked={settings.watchControllers}
            onChange={(isChecked) => updateSettings({ watchControllers: isChecked })}
          />
          {busSession.statusMessage && <div className={`status-line ${busSession.isError ? "is-error" : ""}`}>{busSession.statusMessage}</div>}
          {/* Load details only matter when something fails, so only failures are shown. */}
          {props.wazeStatus.isError && <div className="status-line is-error">Waze: {props.wazeStatus.message}</div>}
          {props.cameraStatus.isError && <div className="status-line is-error">Cámaras: {props.cameraStatus.message}</div>}
          {props.sensorStatus.isError && <div className="status-line is-error">Sensores: {props.sensorStatus.message}</div>}
          {props.trafficLightStatus.isError && <div className="status-line is-error">Semáforos: {props.trafficLightStatus.message}</div>}
          {settings.watchControllers && props.controllerStatus.isError && (
            <div className="status-line is-error">
              Omnia: {props.controllerStatus.message}
              {props.omniaNeedsLogin && (
                <>
                  {" "}
                  <a className="text-link" href={OMNIA_LOGIN_URL} target="_blank" rel="noreferrer">Abrir Omnia</a>
                </>
              )}
            </div>
          )}
          {settings.showTrafficLights && <UnplacedTrafficLights reports={props.unplacedTrafficLightReports} />}
        </FoldingSection>

        <FoldingSection sectionKey="waze" title="Zona de Waze" {...sectionProps}>
          <label className="field-label" htmlFor="waze-area-select">Reportes que se muestran</label>
          <select id="waze-area-select" className="select-input" value={settings.wazeArea} onChange={(changeEvent) => updateSettings({ wazeArea: changeEvent.target.value as WazeAreaPreset })}>
            {WAZE_AREA_PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>{preset.label}</option>
            ))}
          </select>
          {settings.wazeArea === "cameras" && (
            <>
              <label className="field-label" htmlFor="waze-radius-select" style={{ marginTop: 12 }}>Distancia a la cámara más cercana</label>
              <select id="waze-radius-select" className="select-input" value={settings.wazeCameraRadiusMeters} onChange={(changeEvent) => updateSettings({ wazeCameraRadiusMeters: Number(changeEvent.target.value) })}>
                {CAMERA_RADIUS_OPTIONS.map((meters: number) => (
                  <option key={meters} value={meters}>{meters < 1000 ? `${meters} m` : `${meters / 1000} km`}</option>
                ))}
              </select>
            </>
          )}
          <div style={{ marginTop: 8 }}>
            <ToggleRow label="Ocultar rutas nacionales" isChecked={settings.hideWazeRoutes} onChange={(isChecked) => updateSettings({ hideWazeRoutes: isChecked })} />
          </div>
          <label className="field-label" htmlFor="waze-stale-select" style={{ marginTop: 4 }}>Accidentes y detenidos dejan de avisar después de</label>
          <select id="waze-stale-select" className="select-input" value={settings.staleAfterHours} onChange={(changeEvent) => updateSettings({ staleAfterHours: Number(changeEvent.target.value) })}>
            {STALE_HOURS_OPTIONS.map((hours: number) => (
              <option key={hours} value={hours}>{hours ? `${hours} horas` : "Nunca"}</option>
            ))}
          </select>
          <p className="small muted" style={{ margin: "8px 0 0" }}>Waze a veces mantiene un reporte por días (por ejemplo una obra marcada como vehículo detenido). Pasado ese tiempo queda en el mapa como reporte común, sin parpadear ni avisar.</p>
        </FoldingSection>

        <FoldingSection sectionKey="connector" title="CGM Conector" {...sectionProps}>
          <ConnectorSection />
        </FoldingSection>

        <FoldingSection sectionKey="tools" title="Herramientas" {...sectionProps}>
          <button className={`launch-tile ${props.isTravelTimesOpen ? "is-active" : ""}`} onClick={props.onToggleTravelTimes} aria-expanded={props.isTravelTimesOpen}>
            <Icon name="clock" size={20} />
            <span className="grow">
              <span className="tile-title" style={{ display: "block" }}>Tiempos de viaje</span>
              <span className="small muted">Turno tarde 15:45 a 20:30</span>
            </span>
            <span aria-hidden="true">{props.isTravelTimesOpen ? "←" : "→"}</span>
          </button>
          <button className={`launch-tile ${props.isViaPublicaOpen ? "is-active" : ""}`} onClick={props.onToggleViaPublica} aria-expanded={props.isViaPublicaOpen} style={{ marginTop: 8 }}>
            <Icon name="construction" size={20} />
            <span className="grow">
              <span className="tile-title" style={{ display: "block" }}>Actividad en vía pública</span>
              <span className="small muted">Cortes, obras y reservas de la Intendencia</span>
            </span>
            <span aria-hidden="true">{props.isViaPublicaOpen ? "←" : "→"}</span>
          </button>
          <BlankPostTile onNotify={props.onNotify} />
        </FoldingSection>

        <FoldingSection sectionKey="view" title="Vista" {...sectionProps}>
          <ToggleRow label="Modo oscuro" isChecked={settings.isDarkMode} onChange={(isChecked) => updateSettings({ isDarkMode: isChecked })} />
          <ToggleRow label="Detalle en ventana flotante" isChecked={settings.detailStyle === "popup"} onChange={(isChecked) => updateSettings({ detailStyle: isChecked ? "popup" : "drawer" })} />
          <label className="field-label" htmlFor="base-map-select" style={{ marginTop: 12 }}>Mapa base</label>
          <select id="base-map-select" className="select-input" value={BASE_MAPS[settings.baseMapName] ? settings.baseMapName : DEFAULT_BASE_MAP} onChange={(changeEvent) => updateSettings({ baseMapName: changeEvent.target.value })}>
            {Object.keys(BASE_MAPS).map((baseMapName: string) => (
              <option key={baseMapName} value={baseMapName}>{baseMapName}</option>
            ))}
          </select>
        </FoldingSection>
      </div>
    </aside>
  );
}

// "Publicar en X" without an event: every kind of post the popups offer, with its emojis and picture but no
// street, for incidents that are not on the map. Clicking one opens X with the text and copies the picture;
// the operator writes the place (and the rest) by hand in X.
function BlankPostTile({ onNotify }: { onNotify: (message: string, isSuccess: boolean) => void }): ReactElement {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const publish = (preset: XPreset): void => {
    void publishOnX(preset, BLANK_POST_VALUES).then((hasImage: boolean) =>
      onNotify(hasImage ? "Imagen copiada: pegala en el post de X (Cmd/Ctrl+V) y completá la calle" : "No se pudo copiar la imagen: adjuntala a mano", hasImage),
    );
  };
  return (
    <>
      <button className={`launch-tile ${isOpen ? "is-active" : ""}`} onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen} style={{ marginTop: 8 }}>
        <Icon name="send" size={20} />
        <span className="grow">
          <span className="tile-title" style={{ display: "block" }}>Publicar en X</span>
          <span className="small muted">Post en blanco para completar a mano</span>
        </span>
        <span aria-hidden="true">{isOpen ? "↑" : "↓"}</span>
      </button>
      {isOpen && (
        <div className="post-menu-list blank-post-list" role="menu">
          {ALL_X_PRESETS.map((preset: XPreset) => (
            <button key={preset.label} className="post-menu-item" role="menuitem" onClick={() => publish(preset)} title={preset.buildText(BLANK_POST_VALUES)}>
              {preset.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
