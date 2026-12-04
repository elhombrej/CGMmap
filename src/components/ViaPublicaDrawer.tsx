// Right drawer for "Actividad en vía pública": the layer switch, which states and kind of closure to
// ask the Intendencia for, the load status, and the list of works. It opens from the "Vía pública"
// switch in the left sidebar (src/components/Sidebar.tsx). src/App.tsx owns the data (useViaPublica)
// and the settings; clicking a row asks App to frame that work on the map and open its popup.
//
// The data comes through the "CGM Conector" browser extension (src/connector/extensionConnector.ts).
// When it is not installed, the drawer offers the download and the three install steps.

import { useMemo, useState, type ReactElement } from "react";
import type { UpdateSettings, UserSettings } from "../settings";
import type { ViaPublicaData } from "../viaPublica/useViaPublica";
import {
  VIA_PUBLICA_KINDS,
  VIA_PUBLICA_STATES,
  colorForKind,
  summarizeDescription,
  type ViaPublicaKind,
  type ViaPublicaState,
  type ViaPublicaWork,
} from "../viaPublica/viaPublica";
import { Icon } from "../icons";
import { formatClockTime } from "../format";
import { ToggleRow } from "./AlertsDrawer";
import { CONNECTOR_DOWNLOAD_URL, connectorVersion } from "../connector/extensionConnector";

interface ViaPublicaDrawerProps {
  isOpen: boolean;
  settings: UserSettings;
  updateSettings: UpdateSettings;
  data: ViaPublicaData;
  onOpenWork: (work: ViaPublicaWork) => void;
  onClose: () => void;
}

// Lower-case text without accents, so "jose" finds "JOSÉ".
function normalize(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function ViaPublicaDrawer({ isOpen, settings, updateSettings, data, onOpenWork, onClose }: ViaPublicaDrawerProps): ReactElement {
  const [searchText, setSearchText] = useState<string>("");
  // Read on every render: content.js marks the page before the app starts, so this is stable.
  const installedConnectorVersion: string | null = connectorVersion();
  // Kinds the operator hid from the list with the legend chips (the map shows them all).
  const [hiddenKinds, setHiddenKinds] = useState<Set<string>>(new Set());

  const toggleState = (state: ViaPublicaState): void => {
    const states: ViaPublicaState[] = settings.viaPublicaStates.includes(state)
      ? settings.viaPublicaStates.filter((candidate: ViaPublicaState) => candidate !== state)
      : [...settings.viaPublicaStates, state];
    updateSettings({ viaPublicaStates: states });
  };

  // How many works of each kind came back, for the legend.
  const countsByKind: Array<{ code: string; label: string; count: number }> = useMemo(() => {
    const counts: Map<string, { label: string; count: number }> = new Map();
    data.works.forEach((work: ViaPublicaWork) => {
      const entry = counts.get(work.kindCode) ?? { label: work.kindLabel, count: 0 };
      entry.count += 1;
      counts.set(work.kindCode, entry);
    });
    return [...counts.entries()].map(([code, entry]) => ({ code, ...entry }));
  }, [data.works]);

  const visibleWorks: ViaPublicaWork[] = useMemo(() => {
    const query: string = normalize(searchText.trim());
    return data.works.filter((work: ViaPublicaWork) => {
      if (hiddenKinds.has(work.kindCode)) return false;
      if (!query) return true;
      return normalize(`${work.streets} ${work.companyName} ${work.description} ${work.reasonLabel} ${work.requestNumber}`).includes(query);
    });
  }, [data.works, searchText, hiddenKinds]);

  const statusText: string = !settings.showViaPublica
    ? "Capa apagada"
    : data.isLoading
      ? "Cargando…"
      : data.errorMessage
        ? `No se pudo actualizar: ${data.errorMessage}`
        : data.loadedAt
          ? `${data.works.length} afectaciones · actualizado ${formatClockTime(data.loadedAt)}`
          : settings.viaPublicaStates.length ? "" : "Elegí al menos un estado";

  return (
    <aside className={`side-panel right ${isOpen ? "" : "is-hidden"}`} aria-label="Actividad en vía pública" aria-hidden={!isOpen}>
      <header className="panel-header">
        <div className="grow">
          <div className="eyebrow">Intendencia · Movilidad</div>
          <h2 className="split-title">
            Vía pública. <em>Cortes y obras.</em>
          </h2>
        </div>
        <button className="icon-button" onClick={onClose} title="Cerrar" aria-label="Cerrar vía pública" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>

      <div className="panel-scroll">
        <section className="panel-section">
          <ToggleRow label="Mostrar en el mapa" isChecked={settings.showViaPublica} onChange={(isChecked) => updateSettings({ showViaPublica: isChecked })} />

          <div className="field-label" style={{ marginTop: 14 }}>Estado</div>
          <div className="filter-chips" style={{ marginTop: 4 }}>
            {VIA_PUBLICA_STATES.map((state) => (
              <button
                key={state.value}
                className={`filter-chip ${settings.viaPublicaStates.includes(state.value) ? "is-on" : ""}`}
                aria-pressed={settings.viaPublicaStates.includes(state.value)}
                onClick={() => toggleState(state.value)}
              >
                {state.label}
              </button>
            ))}
          </div>

          <label className="field-label" htmlFor="via-publica-kind" style={{ marginTop: 14 }}>Tipo de afectación</label>
          <select
            id="via-publica-kind"
            className="select-input"
            value={settings.viaPublicaKind}
            onChange={(changeEvent) => updateSettings({ viaPublicaKind: changeEvent.target.value })}
          >
            {VIA_PUBLICA_KINDS.map((kind: ViaPublicaKind) => (
              <option key={kind.value} value={kind.value}>{kind.label}</option>
            ))}
          </select>

          <div className="via-publica-status">
            <div className={`status-line grow ${data.errorMessage ? "is-error" : data.loadedAt && !data.isLoading ? "is-ok" : ""}`}>{statusText}</div>
            <button className="icon-button" onClick={data.reload} disabled={!settings.showViaPublica || data.isLoading} title="Actualizar" aria-label="Actualizar vía pública">
              <Icon name="refresh-cw" size={16} className={data.isLoading ? "is-spinning" : ""} />
            </button>
          </div>

          {installedConnectorVersion ? (
            <div className="connector-line small muted">
              <Icon name="check" size={14} /> CGM Conector {installedConnectorVersion} conectado
            </div>
          ) : (
            settings.showViaPublica && (
              <div className="connector-box">
                <strong>Falta la extensión CGM Conector</strong>
                <p className="small">Es la que deja al mapa leer la intranet. Se instala una sola vez en Edge o Chrome:</p>
                <ol className="connector-steps small">
                  <li>Descargá el archivo y descomprimilo en una carpeta que no vayas a borrar.</li>
                  <li>Abrí <b>edge://extensions</b> (o chrome://extensions) y activá <b>Modo de desarrollador</b>.</li>
                  <li>Tocá <b>Cargar desempaquetada</b>, elegí la carpeta y recargá el mapa.</li>
                </ol>
                <a className="button primary with-brackets" href={CONNECTOR_DOWNLOAD_URL} download>
                  Descargar CGM Conector <span className="arrow">→</span>
                </a>
              </div>
            )
          )}
        </section>

        {data.works.length > 0 && (
          <section className="panel-section">
            <div className="eyebrow">
              Afectaciones <span className="count">{visibleWorks.length}</span>
            </div>
            <div className="search-field">
              <Icon name="search" size={14} />
              <input
                className="text-input"
                type="search"
                placeholder="Calle, empresa o solicitud"
                value={searchText}
                onChange={(changeEvent) => setSearchText(changeEvent.target.value)}
                aria-label="Filtrar afectaciones"
              />
            </div>
            <div className="filter-chips">
              {countsByKind.map((entry) => (
                <button
                  key={entry.code}
                  className={`filter-chip ${hiddenKinds.has(entry.code) ? "" : "is-on"}`}
                  aria-pressed={!hiddenKinds.has(entry.code)}
                  title={hiddenKinds.has(entry.code) ? "Mostrar en la lista" : "Ocultar de la lista"}
                  onClick={() =>
                    setHiddenKinds((previous: Set<string>) => {
                      const next: Set<string> = new Set(previous);
                      if (next.has(entry.code)) next.delete(entry.code);
                      else next.add(entry.code);
                      return next;
                    })
                  }
                >
                  <span className="swatch" style={{ background: colorForKind(entry.code) }} />
                  {entry.label} <span className="count">{entry.count}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <div>
          {visibleWorks.map((work: ViaPublicaWork) => (
            <button key={work.identifier} className="event-row" onClick={() => onOpenWork(work)}>
              <span className="event-badge" style={{ ["--pin-color" as string]: work.color }}>
                <Icon name="construction" size={16} strokeWidth={2} />
              </span>
              <div className="grow">
                <div className="event-title">{work.streets}</div>
                <div className="event-meta">{work.dateText}</div>
                {work.description && <div className="event-meta work-summary">{summarizeDescription(work.description, 110)}</div>}
                <div className="event-tags">
                  <span className="tag" style={{ borderColor: work.color, color: work.color }}>{work.kindLabel}</span>
                  {work.stateLabel && <span className="tag">{work.stateLabel}</span>}
                  {work.reasonLabel && <span className="tag">{work.reasonLabel}</span>}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}
