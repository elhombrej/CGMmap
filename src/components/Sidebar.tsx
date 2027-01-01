// Left sidebar: layer switches, which Waze reports count, the "Herramientas" tiles that open the right drawers
// (travel times, communication report, plan check) and the view options. Every section folds with a click on its title; the folded ones are
// remembered per browser (settings.collapsedSections). Turning on the "Vía pública" switch also opens its
// drawer, where its options live. Search and the operator's name live in the top bar (src/components/TopBar.tsx).
// src/App.tsx renders this component and owns all the state it displays.

import { lazy, Suspense, useState, type ReactElement, type ReactNode } from "react";
import { TRAFFIC_LIGHT_SHEET_URL, type TrafficLightReport } from "../trafficLights/useTrafficLightReports";
import type { UpdateSettings, UserSettings } from "../settings";
import type { BusSessionState } from "../buses/useBusSession";
import { BASE_MAPS, DEFAULT_BASE_MAP } from "../map/mapLayers";
import { WAZE_AREA_PRESETS, type WazeAreaPreset } from "../waze/wazeArea";
import { SLOW_TRAFFIC_CAMERA_RADIUS_METERS, SLOW_TRAFFIC_LEVELS } from "../waze/useSlowTrafficNotices";
import { WAZE_KIND_OPTIONS } from "../waze/wazeKinds";
import { useRevealOnOpen } from "../hooks/useRevealOnOpen";
import { friendlyLoadError } from "../api";
import { Icon } from "../icons";
import { ToggleRow } from "./AlertsDrawer";
import { isFestiveSeasonOpen } from "../festive/festiveSeason";
import { ConnectorSection } from "./ConnectorSection";
import { isConnectorInstalled } from "../connector/extensionConnector";
import { OMNIA_LOGIN_URL } from "../controllers/useControllerStatus";
import { UTE_LEVEL_COLORS, UTE_LEVEL_LABELS, type UteLevel } from "../ute/useUteOutages";
import { ALL_X_PRESETS, BLANK_POST_VALUES, EXAMPLE_POST_VALUES, publishOnX, type XPreset } from "../social/xPost";
import { PostMenuList } from "./PostMenuList";
import type { BusCameras, CameraBusStatus } from "../busCameras/useBusCameras";
import { OttoAccountSection } from "./OttoAccountSection";

// Only the admin site has it: in the operators' build the constant is false and the code of src/admin/ is left out.
const AdminTools = __IS_ADMIN_SITE__ ? lazy(() => import("../admin/AdminTools")) : null;

// The "Portal de Trabajo" link at the top of the sidebar.
const PORTAL_DE_TRABAJO_URL: string = "https://filemanagement.sharepoint.com/:u:/r/sites/OperacinCGM/SitePages/Portal-De-Trabajo.aspx?d=wc082e7c571234f2c9097af0a1d5bd191&csf=1&web=2&share=IQDF54LAI3EsT5CXrwodW9GRAe5Co4BSO-VCy0vWz8hYyoU&e=YwklpC";

// The Google map where the cameras are kept, opened from the options of "Cámaras".
const CAMERAS_MAP_URL: string = "https://www.google.com/maps/d/u/1/edit?hl=es&mid=1qNf8NH5MqC4PnCg9AFWg8ZxIaf_f34E&ll=-34.90155212728482%2C-56.1672289873235&z=14";

export interface LoadStatus {
  message: string;
  // The technical error behind `message` (friendlyLoadError in src/api.ts), shown only on hover.
  detail?: string;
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
  // UTE outages (src/ute/useUteOutages.ts): zones in red, UTE's update time and the last error.
  uteRedCount: number;
  // False outside the IM network: the "Líneas de transporte" switch is not shown then.
  canUseTransportLines: boolean;
  uteUpdatedAtText: string;
  uteError: string;
  // "Controladores Omnia" (useControllerStatus): whether it loads and how many are not "On".
  controllerStatus: LoadStatus;
  controllerAlarmCount: number;
  trafficLightStatus: LoadStatus;
  trafficLightOpenCount: number;
  // Reports whose "Ubicación" could not be placed on the map (shown with a link to fix the cell).
  unplacedTrafficLightReports: TrafficLightReport[];
  busSession: BusSessionState;
  // "Buses OTTO": the buses with a live camera (src/busCameras/useBusCameras.ts).
  busCameras: BusCameras;
  // Whether this computer reaches the camera server; without it the switch is hidden.
  hasBusCameraAccess: boolean;
  // Turning the switch on opens the drawer of the cameras, and so does signing in under it.
  onChangeCameraBuses: (isOn: boolean) => void;
  onSignedInToBusCameras: () => void;
  isTravelTimesOpen: boolean;
  onToggleTravelTimes: () => void;
  isCommunicationOpen: boolean;
  onToggleCommunication: () => void;
  isPlanCheckOpen: boolean;
  onTogglePlanCheck: () => void;
  viaPublicaCount: number;
  onSetViaPublicaLayer: (isChecked: boolean) => void;
  onClose: () => void;
  // Short confirmation toasts (App.tsx notify), used by "Publicar en X".
  onNotify: (message: string, isSuccess: boolean) => void;
  // Asks the browser for permission before turning "Aviso del navegador" on (App.tsx enableBrowserNotifications).
  onEnableBrowserNotifications: () => void;
}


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
  // The whole section, title included, is brought into view when it opens.
  const sectionReference = useRevealOnOpen<HTMLElement>(!isCollapsed);
  return (
    <section className={`panel-section folding-section ${isCollapsed ? "is-collapsed" : ""}`} ref={sectionReference}>
      <button type="button" className="section-toggle" onClick={toggle} aria-expanded={!isCollapsed}>
        <span className="eyebrow grow">{title}</span>
        <Icon name="chevron-down" size={16} className="section-chevron" />
      </button>
      {!isCollapsed && <div className="section-body">{children}</div>}
    </section>
  );
}

interface SwitchWithOptionsProps {
  // Remembers whether the options are open (settings.openSwitchOptions).
  switchKey: string;
  label: string;
  meta?: string;
  // Why the layer could not be loaded, or "". The row says "con error", with the reason on hover: nothing else in the
  // panel tells that what the map shows may be old.
  problem?: string;
  isChecked: boolean;
  onChange: (isChecked: boolean) => void;
  settings: UserSettings;
  updateSettings: UpdateSettings;
  // The switch's own options, shown under it when its arrow is open. Without them there is no arrow.
  children?: ReactNode;
}

// Festive glyph and pastel colour drawn left of each layer row in "Modo navidad" (hidden otherwise, see navidad.css).
const FESTIVE_ROW_DECORATION: Record<string, { iconName: string; color: string }> = {
  cameraBuses: { iconName: "santa-hat", color: "#d9536a" },
  cameras: { iconName: "star", color: "#e0b24f" },
  waze: { iconName: "santa-hat", color: "#d9707a" },
  trafficLights: { iconName: "tree", color: "#4e8a72" },
  buses: { iconName: "wreath", color: "#4e8a72" },
  viaPublica: { iconName: "gift", color: "#8f7cc4" },
  sensors: { iconName: "snowflake", color: "#5aa3c7" },
  transportLines: { iconName: "candy-cane", color: "#d9707a" },
  ute: { iconName: "bell-ring", color: "#e0b24f" },
  controllers: { iconName: "ornament", color: "#d9707a" },
};

// The failure of a layer, for its row; "" while it loads well.
function problemOf(status: LoadStatus): string {
  return status.isError ? status.message : "";
}

// A layer switch with its options right under it: the arrow on the left opens them, the switch keeps working
// on its own. Every layer's configuration lives here, instead of in separate sections.
function SwitchWithOptions({ switchKey, label, meta, problem, isChecked, onChange, settings, updateSettings, children }: SwitchWithOptionsProps): ReactElement {
  const isOpen: boolean = Boolean(children) && settings.openSwitchOptions.includes(switchKey);
  // The switch and its options together are brought into view when the options open.
  const wrapperReference = useRevealOnOpen<HTMLDivElement>(isOpen);
  const toggle = (): void =>
    updateSettings({ openSwitchOptions: isOpen ? settings.openSwitchOptions.filter((key: string) => key !== switchKey) : [...settings.openSwitchOptions, switchKey] });
  return (
    <div className={`switch-with-options ${isOpen ? "is-open" : ""}`} ref={wrapperReference}>
      {/* The key is how SwitchSpotlight.tsx finds the row. */}
      <div className="switch-line" data-switch-key={switchKey}>
        {children ? (
          <button type="button" className="switch-options-toggle" onClick={toggle} aria-expanded={isOpen} title={isOpen ? `Ocultar opciones de ${label}` : `Opciones de ${label}`} aria-label={`Opciones de ${label}`}>
            <Icon name="chevron-down" size={14} className="section-chevron" />
          </button>
        ) : (
          <span className="switch-options-spacer" aria-hidden="true" />
        )}
        {FESTIVE_ROW_DECORATION[switchKey] && (
          <span className="festive-row-icon" aria-hidden="true" style={{ color: FESTIVE_ROW_DECORATION[switchKey].color }}>
            <Icon name={FESTIVE_ROW_DECORATION[switchKey].iconName} size={16} strokeWidth={2} />
          </span>
        )}
        <ToggleRow label={label} meta={meta} problem={problem} isChecked={isChecked} onChange={onChange} />
      </div>
      {isOpen && <div className="switch-options">{children}</div>}
    </div>
  );
}

// "N reportes sin ubicar": the traffic-light reports whose typed place matched no corner. Folded by default;
// each line shows what was typed and links to its cell in the sheet so it can be corrected by hand.
function UnplacedTrafficLights({ reports }: { reports: TrafficLightReport[] }): ReactElement | null {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const listReference = useRevealOnOpen<HTMLUListElement>(isOpen);
  if (!reports.length) return <div className="small muted">Todos los reportes están ubicados en el mapa.</div>;
  return (
    <div>
      <button type="button" className="unplaced-toggle" onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}>
        <Icon name="triangle-alert" size={14} />
        <span className="grow">{reports.length} reporte{reports.length === 1 ? "" : "s"} de semáforo sin ubicar</span>
        <Icon name="chevron-down" size={14} className={isOpen ? "" : "section-chevron"} />
      </button>
      {isOpen && (
        <ul className="unplaced-list" ref={listReference}>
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
  const { busCameras } = props;
  const connectedCameraBusCount: number = busCameras.buses.filter((bus: CameraBusStatus) => bus.isConnected).length;
  // Read once per render: the extension announces itself when the page loads.
  const hasConnector: boolean = isConnectorInstalled();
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
        {/* Quick access to the Portal de Trabajo, above the layers; opens in a new window. */}
        <a className="portal-link" href={PORTAL_DE_TRABAJO_URL} target="_blank" rel="noopener noreferrer">
          <Icon name="users" size={18} />
          <span className="grow">Portal de Trabajo</span>
          <Icon name="external-link" size={16} />
        </a>
        {/* Look of the whole app: the normal "Modo trabajo" or the temporary festive "Modo navidad" (src/styles/navidad.css). */}
        {isFestiveSeasonOpen() && (
        <div className="mode-switch" role="radiogroup" aria-label="Modo de la aplicación">
          <button type="button" role="radio" aria-checked={!settings.isFestiveMode} className={`mode-switch-option ${settings.isFestiveMode ? "" : "is-selected"}`} onClick={() => updateSettings({ isFestiveMode: false })}>
            <Icon name="users" size={15} /> Modo trabajo
          </button>
          <button type="button" role="radio" aria-checked={settings.isFestiveMode} className={`mode-switch-option ${settings.isFestiveMode ? "is-selected" : ""}`} onClick={() => updateSettings({ isFestiveMode: true })}>
            <Icon name="tree" size={15} /> Modo navidad
          </button>
        </div>
        )}
        {AdminTools && (
          <FoldingSection sectionKey="admin" title="Administración" {...sectionProps}>
            <Suspense fallback={<p className="small muted">Cargando…</p>}>
              <AdminTools onNotify={props.onNotify} />
            </Suspense>
          </FoldingSection>
        )}

        <FoldingSection sectionKey="layers" title="Capas" {...sectionProps}>
          <SwitchWithOptions switchKey="cameras" label="Cámaras" problem={problemOf(props.cameraStatus)} meta={String(props.cameraCount || "")} isChecked={settings.showCameras} onChange={(isChecked) => updateSettings({ showCameras: isChecked })} {...sectionProps}>
            <ToggleRow label="Ocultar con el mapa alejado al máximo" isChecked={settings.hideCamerasWhenFarthest} onChange={(isChecked) => updateSettings({ hideCamerasWhenFarthest: isChecked })} />
            <p className="small muted switch-note">Al acercar un poco el mapa, las cámaras vuelven a aparecer.</p>
            <a className="sheet-link" href={CAMERAS_MAP_URL} target="_blank" rel="noopener noreferrer">
              <Icon name="cctv" size={16} />
              <span className="grow">Abrir mapa de cámaras</span>
              <Icon name="external-link" size={14} />
            </a>
          </SwitchWithOptions>
          <SwitchWithOptions switchKey="waze" label="Waze" problem={problemOf(props.wazeStatus)} meta={String(props.wazeAlertCount || "")} isChecked={settings.showWaze} onChange={(isChecked) => updateSettings({ showWaze: isChecked })} {...sectionProps}>
            <WazeOptions settings={settings} updateSettings={updateSettings} />
          </SwitchWithOptions>
          <SwitchWithOptions
            switchKey="trafficLights"
            problem={problemOf(props.trafficLightStatus)}
            label="Semáforos"
            meta={props.trafficLightOpenCount ? String(props.trafficLightOpenCount) : ""}
            isChecked={settings.showTrafficLights}
            onChange={(isChecked) => updateSettings({ showTrafficLights: isChecked })}
            {...sectionProps}
          >
            <a className="sheet-link" href={TRAFFIC_LIGHT_SHEET_URL} target="_blank" rel="noopener noreferrer">
              <Icon name="table" size={16} />
              <span className="grow">Abrir planilla de reportes</span>
              <Icon name="external-link" size={14} />
            </a>
            <UnplacedTrafficLights reports={props.unplacedTrafficLightReports} />
          </SwitchWithOptions>
          {/* Turning it on signs in with a shared account. Without those, its options open, where the sign-in form is. */}
          {props.hasBusCameraAccess && (
            <SwitchWithOptions
              switchKey="cameraBuses"
              problem={settings.showCameraBuses ? busCameras.errorMessage : ""}
              label="Buses OTTO"
              meta={settings.showCameraBuses ? (busCameras.sessionKey ? (busCameras.hasLoaded ? String(connectedCameraBusCount) : "") : busCameras.automaticSignInState === "working" ? "ingresando…" : busCameras.automaticSignInState === "allInUse" ? "cuentas en uso" : "falta ingresar") : ""}
              isChecked={settings.showCameraBuses}
              onChange={(isChecked) => {
                if (isChecked && !busCameras.sessionKey && !settings.usesSharedOttoAccounts) updateSettings({ openSwitchOptions: [...settings.openSwitchOptions.filter((key: string) => key !== "cameraBuses"), "cameraBuses"] });
                props.onChangeCameraBuses(isChecked);
              }}
              {...sectionProps}
            >
              {busCameras.sessionKey && (
                <>
                  <ToggleRow label="Mostrar todos en el mapa" isChecked={settings.showAllCameraBuses} onChange={(isChecked) => updateSettings({ showAllCameraBuses: isChecked })} />
                  <ToggleRow label="Mostrar los que van al punto elegido" isChecked={settings.showApproachingCameraBuses} onChange={(isChecked) => updateSettings({ showApproachingCameraBuses: isChecked })} />
                  <ToggleRow label="Avisar si un bus va a un incidente sin ver o a un punto mío" isChecked={settings.notifyApproachingCameraBuses} onChange={(isChecked) => updateSettings({ notifyApproachingCameraBuses: isChecked })} />
                  <ToggleRow label="Avisar si un bus va a un controlador caído sin marcar" isChecked={settings.notifyBusesToDownControllers} onChange={(isChecked) => updateSettings({ notifyBusesToDownControllers: isChecked })} />
                  <ToggleRow label="Avisar si un bus graba un incidente no ubicable" isChecked={settings.notifyNotFoundVideos} onChange={(isChecked) => updateSettings({ notifyNotFoundVideos: isChecked })} />
                  <p className="small muted switch-note">Tocá un bus en el mapa para ver su cámara y su recorrido. En naranja, los que van al incidente, controlador, semáforo o punto elegido. Con clic derecho en el mapa agregás un punto tuyo.</p>
                </>
              )}
              <OttoAccountSection busCameras={busCameras} settings={settings} updateSettings={updateSettings} onSignedIn={() => {
                updateSettings({ showCameraBuses: true });
                props.onSignedInToBusCameras();
              }} />
            </SwitchWithOptions>
          )}
          <SwitchWithOptions
            switchKey="buses"
            problem={busSession.isError ? busSession.statusMessage : ""}
            label="Todos los buses"
            meta={busSession.secondsLeft && busSession.showAllBuses ? `${busSession.allCount} · ${busSession.secondsLeft} s` : ""}
            isChecked={busSession.showAllBuses}
            onChange={busSession.setShowAllBuses}
            {...sectionProps}
          >
            <p className="small muted switch-note">Todos los ómnibus de la ciudad en vivo, tengan o no cámara.</p>
          </SwitchWithOptions>
          {/* Like Omnia below, Vía pública is read only through the CGM Conector, so without it the switch is hidden. */}
          {hasConnector && (
            <SwitchWithOptions
              switchKey="viaPublica"
              label="Vía pública"
              meta={settings.showViaPublica && props.viaPublicaCount ? String(props.viaPublicaCount) : ""}
              isChecked={settings.showViaPublica}
              onChange={props.onSetViaPublicaLayer}
              {...sectionProps}
            >
              <ViaPublicaOptions />
            </SwitchWithOptions>
          )}
          <SwitchWithOptions
            switchKey="sensors"
            problem={problemOf(props.sensorStatus)}
            label="Sensores Acyclica"
            meta={props.sensorDownCount ? `${props.sensorDownCount} caído${props.sensorDownCount === 1 ? "" : "s"}` : ""}
            isChecked={settings.showSensors}
            onChange={(isChecked) => updateSettings({ showSensors: isChecked })}
            {...sectionProps}
          >
            <ToggleRow label="Mantener sensores en rojo" isChecked={settings.keepDownSensors} onChange={(isChecked) => updateSettings({ keepDownSensors: isChecked })} />
            <p className="small muted switch-note">Con el switch de Acyclica apagado, siguen mostrándose los sensores caídos (en rojo). Avisa cuando un sensor se cae o vuelve, con el switch prendido o con esta opción.</p>
          </SwitchWithOptions>
          <SwitchWithOptions
            switchKey="ute"
            problem={(settings.showUte || settings.keepUteRedZones) && props.uteError ? friendlyLoadError(props.uteError) : ""}
            label="UTE"
            meta={props.uteRedCount ? `${props.uteRedCount} en rojo` : ""}
            isChecked={settings.showUte}
            onChange={(isChecked) => updateSettings({ showUte: isChecked })}
            {...sectionProps}
          >
            <UteOptions settings={settings} updateSettings={updateSettings} updatedAtText={props.uteUpdatedAtText} />
          </SwitchWithOptions>
          {/* Omnia is read only through the CGM Conector extension: without it these switches could never work, so
              they are not shown at all (the "CGM Conector" section below offers the download). */}
          {hasConnector && (
            <>
              <SwitchWithOptions
                switchKey="controllers"
                problem={problemOf(props.controllerStatus)}
                label="Controladores Omnia"
                meta={props.controllerAlarmCount ? `${props.controllerAlarmCount} fuera de On` : ""}
                isChecked={settings.watchControllers}
                onChange={(isChecked) => updateSettings({ watchControllers: isChecked })}
                {...sectionProps}
              >
                <ToggleRow label="Mantener controladores fuera de On" isChecked={settings.keepDownControllers} onChange={(isChecked) => updateSettings({ keepDownControllers: isChecked })} />
                <p className="small muted switch-note">
                  Prendido: muestra también los controladores en On (verde). Con esta opción, los que no están en On se muestran y avisan aunque el switch esté apagado; sin ella, quedan ocultos y en silencio. Lee Omnia por la extensión CGM Conector e inicia sesión solo; si no puede, iniciá sesión en Omnia en este navegador.{" "}
                  <a className="text-link" href={OMNIA_LOGIN_URL} target="_blank" rel="noreferrer">Abrir Omnia</a>
                </p>
              </SwitchWithOptions>
            </>
          )}
          {props.canUseTransportLines && (
          <SwitchWithOptions
            switchKey="transportLines"
            label="Líneas de transporte"
            isChecked={settings.showTransportLines}
            onChange={(isChecked) => updateSettings({ showTransportLines: isChecked })}
            {...sectionProps}
          >
            <p className="small muted switch-note">
              Principales líneas de transporte (recorridos de ómnibus de la Intendencia). Si ocurren incidentes sobre estas calles, hay que publicarlos en X.
            </p>
          </SwitchWithOptions>
          )}
        </FoldingSection>

        <FoldingSection sectionKey="tools" title="Herramientas" {...sectionProps}>
          <DrawerTile iconName="clock" title="Tiempos de viaje" description="Consultá los tiempos de viaje entre puntos" isOpen={props.isTravelTimesOpen} onToggle={props.onToggleTravelTimes} />
          <DrawerTile iconName="table" title="Reporte de comunicación" description="El documento de las 16:45 y 17:30 y los últimos 10 minutos" isOpen={props.isCommunicationOpen} onToggle={props.onToggleCommunication} />
          {/* Reads Omnia through the CGM Conector, so it is hidden without the extension, like the Omnia layer. */}
          {hasConnector && <DrawerTile iconName="traffic-light" title="Validar planes" description="Planes de los controladores a las 08:00 y 17:00" isOpen={props.isPlanCheckOpen} onToggle={props.onTogglePlanCheck} />}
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

        {/* Which Waze kinds raise a notification, and how (moved here from the notifications drawer). */}
        <FoldingSection sectionKey="follow" title="Seguir y avisar" {...sectionProps}>
          <ToggleRow label="Accidentes" isChecked={settings.watchAccidents} onChange={(isChecked) => updateSettings({ watchAccidents: isChecked })} />
          <ToggleRow label="Vehículos detenidos" isChecked={settings.watchStopped} onChange={(isChecked) => updateSettings({ watchStopped: isChecked })} />
          <ToggleRow label="Sonido" isChecked={settings.playSound} onChange={(isChecked) => updateSettings({ playSound: isChecked })} />
          <ToggleRow
            label="Aviso del navegador"
            isChecked={settings.browserNotifications}
            onChange={(isChecked) => (isChecked ? props.onEnableBrowserNotifications() : updateSettings({ browserNotifications: false }))}
          />
        </FoldingSection>

        <FoldingSection sectionKey="connector" title="CGM Conector" {...sectionProps}>
          <ConnectorSection />
        </FoldingSection>
      </div>
    </aside>
  );
}

interface DrawerTileProps {
  iconName: string;
  title: string;
  description: string;
  isOpen: boolean;
  onToggle: () => void;
}

// A tile of the "Herramientas" section that opens or closes one of the right drawers, which App.tsx renders.
// The top margin separates each tile from the one above it.
function DrawerTile({ iconName, title, description, isOpen, onToggle }: DrawerTileProps): ReactElement {
  return (
    <button className={`launch-tile ${isOpen ? "is-active" : ""}`} onClick={onToggle} aria-expanded={isOpen} style={{ marginBottom: 8 }}>
      <Icon name={iconName} size={20} />
      <span className="grow">
        <span className="tile-title" style={{ display: "block" }}>{title}</span>
        <span className="small muted">{description}</span>
      </span>
      <span aria-hidden="true">{isOpen ? "←" : "→"}</span>
    </button>
  );
}

// "Publicar en X" without an event: every kind of post the popups offer, with its emojis and picture but no
// street, for incidents that are not on the map. Clicking one opens X with the text and copies the picture;
// the operator writes the place (and the rest) by hand in X.
function BlankPostTile({ onNotify }: { onNotify: (message: string, isSuccess: boolean) => void }): ReactElement {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const listReference = useRevealOnOpen<HTMLDivElement>(isOpen);
  const publish = (preset: XPreset, imageFile: string): void => {
    void publishOnX(preset, BLANK_POST_VALUES, imageFile).then((hasImage: boolean) =>
      onNotify(hasImage ? "Imagen copiada: pegala en el post de X (Cmd/Ctrl+V) y completá la calle" : "No se pudo copiar la imagen: adjuntala a mano", hasImage),
    );
  };
  return (
    <>
      <button className={`launch-tile ${isOpen ? "is-active" : ""}`} onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}>
        <Icon name="x-logo" size={18} />
        <span className="grow">
          <span className="tile-title" style={{ display: "block" }}>Publicar en X</span>
          <span className="small muted">Post en blanco para completar a mano</span>
        </span>
        <span aria-hidden="true">{isOpen ? "↑" : "↓"}</span>
      </button>
      {isOpen && (
        <PostMenuList presets={ALL_X_PRESETS} previewValues={EXAMPLE_POST_VALUES} previewPrefix={"Ejemplo:\n\n"} className="blank-post-list" listReference={listReference} onPublish={publish} />
      )}
    </>
  );
}

// Options of the "UTE" switch: UTE's colour key and "Mantener zonas rojas".
function UteOptions({ settings, updateSettings, updatedAtText }: { settings: UserSettings; updateSettings: UpdateSettings; updatedAtText: string }): ReactElement {
  return (
    <>
      <p className="small muted switch-note">Zonas urbanas de UTE pintadas por el porcentaje de clientes sin luz por cortes no programados, como en el mapa de UTE.</p>
      <div className="ute-legend">
        {([2, 3, 4, 5] as UteLevel[]).map((level: UteLevel) => (
          <span key={level} className="ute-legend-item">
            <span className="ute-legend-swatch" style={{ background: UTE_LEVEL_COLORS[level] }} />
            {UTE_LEVEL_LABELS[level]}
          </span>
        ))}
      </div>
      <div style={{ marginTop: 10 }}>
        <ToggleRow label="Mantener zonas rojas" isChecked={settings.keepUteRedZones} onChange={(isChecked) => updateSettings({ keepUteRedZones: isChecked })} />
      </div>
      <p className="small muted switch-note">Con el switch de UTE apagado, siguen mostrándose las zonas en rojo (10 % o más sin luz). Avisa cuando una zona pasa a rojo, con el switch prendido o con esta opción.</p>
      {updatedAtText && <p className="small muted" style={{ margin: "6px 0 0" }}>Datos de UTE: {updatedAtText}</p>}
    </>
  );
}

interface SwitchGroupProps {
  // Remembers whether the group is open (settings.openSwitchOptions).
  groupKey: string;
  title: string;
  // What is chosen, readable with the group closed.
  summary: string;
  settings: UserSettings;
  updateSettings: UpdateSettings;
  children: ReactNode;
}

// A folding group of switches inside the options of a layer, closed at first. Used by WazeOptions below.
function SwitchGroup({ groupKey, title, summary, settings, updateSettings, children }: SwitchGroupProps): ReactElement {
  const isOpen: boolean = settings.openSwitchOptions.includes(groupKey);
  const groupReference = useRevealOnOpen<HTMLDivElement>(isOpen);
  const toggle = (): void =>
    updateSettings({ openSwitchOptions: isOpen ? settings.openSwitchOptions.filter((key: string) => key !== groupKey) : [...settings.openSwitchOptions, groupKey] });
  return (
    <div className={`switch-group ${isOpen ? "is-open" : ""}`} ref={groupReference}>
      <button type="button" className="switch-group-toggle" onClick={toggle} aria-expanded={isOpen}>
        <span className="grow">{title}</span>
        <span className="switch-group-summary">{summary}</span>
        <Icon name="chevron-down" size={14} className="section-chevron" />
      </button>
      {isOpen && <div className="switch-group-body">{children}</div>}
    </div>
  );
}

// The Waze switch's options: which kinds of report are drawn ("Qué mostrar", src/waze/wazeKinds.ts), which levels of
// demora notify (src/waze/useSlowTrafficNotices.ts), and which area counts.
function WazeOptions({ settings, updateSettings }: { settings: UserSettings; updateSettings: UpdateSettings }): ReactElement {
  const hiddenKinds: Set<string> = new Set(settings.wazeHiddenKinds);
  const toggleKind = (kind: string): void =>
    updateSettings({ wazeHiddenKinds: hiddenKinds.has(kind) ? settings.wazeHiddenKinds.filter((hidden: string) => hidden !== kind) : [...settings.wazeHiddenKinds, kind] });
  const shownKindCount: number = WAZE_KIND_OPTIONS.filter((option) => !hiddenKinds.has(option.value)).length;
  const chosenLevels: number[] = settings.slowTrafficLevels;
  const toggleLevel = (level: number): void =>
    updateSettings({ slowTrafficLevels: chosenLevels.includes(level) ? chosenLevels.filter((chosen: number) => chosen !== level) : [...chosenLevels, level].sort() });
  const levelSummary: string = chosenLevels.length ? `Nivel ${chosenLevels.join(", ")}` : "Ninguno";
  return (
    <>
      <SwitchGroup groupKey="wazeKinds" title="Qué mostrar" summary={`${shownKindCount} de ${WAZE_KIND_OPTIONS.length}`} settings={settings} updateSettings={updateSettings}>
        <p className="small muted switch-note">Accidentes y vehículos detenidos se muestran siempre.</p>
        {WAZE_KIND_OPTIONS.map((option) => (
          <ToggleRow key={option.value} label={option.label} isChecked={!hiddenKinds.has(option.value)} onChange={() => toggleKind(option.value)} />
        ))}
      </SwitchGroup>
      <SwitchGroup groupKey="slowTrafficLevels" title="Avisar demoras" summary={levelSummary} settings={settings} updateSettings={updateSettings}>
        <p className="small muted switch-note">Elegí qué niveles de Waze avisan. Solo avisan las demoras a {SLOW_TRAFFIC_CAMERA_RADIUS_METERS} m o menos de una cámara; el resto se ve en el mapa sin avisar.</p>
        <ToggleRow label="Solo calles con ómnibus" isChecked={settings.slowTrafficBusStreetsOnly} onChange={(isChecked) => updateSettings({ slowTrafficBusStreetsOnly: isChecked })} />
        <p className="small muted switch-note">Avisa solo en las calles por donde pasan ómnibus, según los recorridos de la Intendencia. Apagado, avisa en todas. Fuera de la red de la Intendencia los recorridos no se pueden leer y también avisa en todas.</p>
        {SLOW_TRAFFIC_LEVELS.map(({ level, label }) => (
          <ToggleRow key={level} label={label} isChecked={chosenLevels.includes(level)} onChange={() => toggleLevel(level)} />
        ))}
        <p className="small muted switch-note">Cada demora avisa una sola vez. Las calles que se tocan son un solo incidente, como los cortes de una feria, y también lo que esté en la misma calle a menos de 500 m. Aunque se mueva, crezca o cambie de nivel, no avisa de nuevo hasta 3 horas después de que Waze la deje de enviar. Los niveles 1 a 4 avisan con un minuto o más de retraso.</p>
      </SwitchGroup>
      <div style={{ marginTop: 10 }}>
        <ToggleRow label="Combinar reportes similares" isChecked={settings.combineSimilarReports} onChange={(isChecked) => updateSettings({ combineSimilarReports: isChecked })} />
      </div>
      <p className="small muted switch-note">Varios reportes del mismo incidente se ven como uno, con la cantidad: a menos de 200 m (aunque sean de calles distintas, como una esquina) o a menos de 500 m en la misma calle, sin importar el sentido. Se recuerdan 3 horas desde el último reporte, así que uno que Waze vuelve a enviar no avisa de nuevo y conserva su "Visto" y sus comentarios. Avisa solo el primero.</p>
      <label className="field-label" htmlFor="waze-area-select" style={{ marginTop: 14 }}>Zona</label>
      <select id="waze-area-select" className="select-input" value={settings.wazeArea} onChange={(changeEvent) => updateSettings({ wazeArea: changeEvent.target.value as WazeAreaPreset })}>
        {WAZE_AREA_PRESETS.map((preset) => (
          <option key={preset.value} value={preset.value}>{preset.label}</option>
        ))}
      </select>
      <div style={{ marginTop: 8 }}>
        <ToggleRow label="Ocultar rutas nacionales" isChecked={settings.hideWazeRoutes} onChange={(isChecked) => updateSettings({ hideWazeRoutes: isChecked })} />
      </div>
      <p className="small muted" style={{ margin: "8px 0 0" }}>Accidentes y vehículos detenidos dejan de avisar después de 12 horas: Waze a veces mantiene un reporte por días. Pasado ese tiempo quedan en el mapa como reporte común, sin parpadear ni avisar.</p>
    </>
  );
}

// The "Vía pública" switch's options: what the layer is. Turning the switch on opens the right drawer
// (src/components/ViaPublicaDrawer.tsx), which holds the configuration and the list of works.
function ViaPublicaOptions(): ReactElement {
  return (
    <p className="small muted switch-note">
      Cortes de calle y obras en la vía pública que informa la Intendencia, con sus fechas, motivo y empresa. El estado y el tipo de afectación se eligen en el panel de la derecha.
    </p>
  );
}
