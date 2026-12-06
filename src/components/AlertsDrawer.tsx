// Right drawer: the shared list of accidents and stopped vehicles. "Activos" shows what is in the
// Waze feed right now; "Historial" shows everything from the last 24 hours. Both come from the
// backend (useSharedState polls it), so every operator sees the same list and the same reviews.
//
// Review filters (Pendientes / Vistos / No ubicables) make it easy to see what still needs eyes.
// Clicking a row asks App to fly the map there and open the popup with the review buttons.

import { useMemo, useState, type ReactElement } from "react";
import type { TrackedEvent, EventViewer } from "../../shared/types";
import type { ConnectionState } from "../hooks/useSharedState";
import type { UpdateSettings, UserSettings } from "../settings";
import { Icon } from "../icons";
import { describeEvent, formatClockTime, formatTimeAgo } from "../format";

type DrawerTab = "active" | "history";
type ReviewFilter = "all" | "pending" | "confirmed" | "not_found";

interface AlertsDrawerProps {
  isOpen: boolean;
  trackedEvents: TrackedEvent[];
  unreadIdentifiers: Set<string>;
  connectionState: ConnectionState;
  onlineUserNames: string[];
  settings: UserSettings;
  updateSettings: UpdateSettings;
  onClose: () => void;
  onOpenEvent: (trackedEvent: TrackedEvent) => void;
  onEnableBrowserNotifications: () => void;
  now: number;
}

// Which review bucket an event falls in.
function reviewBucket(trackedEvent: TrackedEvent): Exclude<ReviewFilter, "all"> {
  return trackedEvent.review?.status ?? "pending";
}

const FILTER_OPTIONS: Array<{ value: ReviewFilter; label: string; color: string }> = [
  { value: "all", label: "Todos", color: "var(--adg-fg)" },
  { value: "pending", label: "Pendientes", color: "var(--review-pending)" },
  { value: "confirmed", label: "Vistos", color: "var(--review-confirmed)" },
  { value: "not_found", label: "No ubicables", color: "var(--review-not-found)" },
];

export function AlertsDrawer(props: AlertsDrawerProps): ReactElement {
  const [tab, setTab] = useState<DrawerTab>("active");
  // Opens on "Pendientes": what still needs someone to look at it on the cameras.
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("pending");
  const { settings, updateSettings } = props;

  // Only the kinds this user follows; the server still tracks both for everybody.
  const watchedEvents: TrackedEvent[] = useMemo(
    () => props.trackedEvents.filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? settings.watchAccidents : settings.watchStopped)),
    [props.trackedEvents, settings.watchAccidents, settings.watchStopped],
  );
  const activeEvents: TrackedEvent[] = useMemo(
    () => watchedEvents.filter((trackedEvent: TrackedEvent) => trackedEvent.isActive).sort((first, second) => second.publishedAt - first.publishedAt),
    [watchedEvents],
  );
  const tabEvents: TrackedEvent[] = tab === "active" ? activeEvents : watchedEvents;

  const countsByFilter: Record<ReviewFilter, number> = useMemo(() => {
    const counts: Record<ReviewFilter, number> = { all: tabEvents.length, pending: 0, confirmed: 0, not_found: 0 };
    tabEvents.forEach((trackedEvent: TrackedEvent) => counts[reviewBucket(trackedEvent)]++);
    return counts;
  }, [tabEvents]);

  const visibleEvents: TrackedEvent[] = reviewFilter === "all" ? tabEvents : tabEvents.filter((trackedEvent: TrackedEvent) => reviewBucket(trackedEvent) === reviewFilter);

  const isOnline: boolean = props.connectionState === "online";

  return (
    <aside className={`side-panel right ${props.isOpen ? "" : "is-hidden"}`} aria-label="Alertas" aria-hidden={!props.isOpen}>
      <header className="panel-header">
        <div className="grow">
          <div className="eyebrow">Alertas compartidas · 24 h</div>
          <h2 className="split-title">
            Accidentes. <em>Vehículos detenidos.</em>
          </h2>
          <div className="online-strip" title={props.onlineUserNames.join(", ")}>
            <span className={`online-dot ${isOnline ? "" : "is-offline"}`} />
            {isOnline
              ? `${props.onlineUserNames.length} en línea${props.onlineUserNames.length ? ": " + props.onlineUserNames.join(", ") : ""}`
              : props.connectionState === "connecting" ? "Conectando…" : "Sin conexión, reintentando…"}
          </div>
        </div>
        <button className="icon-button" onClick={props.onClose} title="Cerrar" aria-label="Cerrar alertas" style={{ color: "inherit" }}>
          <Icon name="x" size={20} />
        </button>
      </header>

      <div className="panel-scroll">
        <section className="panel-section">
          <div className="segmented" role="tablist">
            <button role="tab" aria-selected={tab === "active"} className={tab === "active" ? "is-on" : ""} onClick={() => setTab("active")}>
              Activos {activeEvents.length}
            </button>
            <button role="tab" aria-selected={tab === "history"} className={tab === "history" ? "is-on" : ""} onClick={() => setTab("history")}>
              Historial {watchedEvents.length}
            </button>
          </div>
          <div className="filter-chips">
            {FILTER_OPTIONS.map((option) => (
              <button key={option.value} className={`filter-chip ${reviewFilter === option.value ? "is-on" : ""}`} onClick={() => setReviewFilter(option.value)}>
                <span className="swatch" style={{ background: option.color }} />
                {option.label} <span className="count">{countsByFilter[option.value]}</span>
              </button>
            ))}
          </div>
        </section>

        {visibleEvents.length === 0 ? (
          <div className="empty-state">
            {tab === "active" ? "Sin accidentes ni vehículos detenidos ahora." : "Nada en las últimas 24 horas."}
          </div>
        ) : (
          visibleEvents.map((trackedEvent: TrackedEvent) => (
            <EventRow
              key={trackedEvent.identifier}
              trackedEvent={trackedEvent}
              isUnread={props.unreadIdentifiers.has(trackedEvent.identifier)}
              now={props.now}
              onOpen={() => props.onOpenEvent(trackedEvent)}
            />
          ))
        )}

        <section className="panel-section" style={{ borderTop: "1px solid var(--adg-border)", marginTop: 12 }}>
          <div className="eyebrow">Seguir y avisar</div>
          <ToggleRow label="Accidentes" isChecked={settings.watchAccidents} onChange={(isChecked) => updateSettings({ watchAccidents: isChecked })} />
          <ToggleRow label="Vehículos detenidos" isChecked={settings.watchStopped} onChange={(isChecked) => updateSettings({ watchStopped: isChecked })} />
          <ToggleRow label="Sonido" isChecked={settings.playSound} onChange={(isChecked) => updateSettings({ playSound: isChecked })} />
          <ToggleRow
            label="Aviso del navegador"
            isChecked={settings.browserNotifications}
            onChange={(isChecked) => (isChecked ? props.onEnableBrowserNotifications() : updateSettings({ browserNotifications: false }))}
          />
        </section>
      </div>
    </aside>
  );
}

interface EventRowProps {
  trackedEvent: TrackedEvent;
  isUnread: boolean;
  now: number;
  onOpen: () => void;
}

// One event in the list: badge with the same ring as the map pin, title, times and status tags.
function EventRow({ trackedEvent, isUnread, now, onOpen }: EventRowProps): ReactElement {
  const review = trackedEvent.review;
  // Same ring as the map pin: the review decision wins, then light blue once someone opened the event.
  const viewers: EventViewer[] = trackedEvent.viewers ?? [];
  const ringClass: string =
    review?.status === "confirmed" ? "is-confirmed" : review?.status === "not_found" ? "is-not-found" : viewers.length > 0 ? "is-viewed" : "";
  return (
    <button className={`event-row ${isUnread ? "is-unread" : ""} ${trackedEvent.isActive ? "" : "is-ended"}`} onClick={onOpen}>
      <span className={`event-badge ${ringClass}`} style={{ ["--pin-color" as string]: trackedEvent.color }}>
        <Icon name={trackedEvent.iconName} size={16} strokeWidth={2} />
      </span>
      <div className="grow">
        <div className="event-title">{describeEvent(trackedEvent)}</div>
        <div className="event-meta">
          Reportado {formatClockTime(trackedEvent.publishedAt || trackedEvent.firstSeenAt)} · {formatTimeAgo(trackedEvent.publishedAt || trackedEvent.firstSeenAt, now)}
          {trackedEvent.city ? ` · ${trackedEvent.city}` : ""}
        </div>
        <div className="event-tags">
          {trackedEvent.isActive ? (
            <span className="tag is-active">Activo</span>
          ) : (
            <span className="tag">Terminó {formatTimeAgo(trackedEvent.endedAt ?? trackedEvent.lastSeenAt, now)}</span>
          )}
          {review ? (
            <span className={`tag ${review.status === "confirmed" ? "is-confirmed" : "is-not-found"}`}>
              <Icon name={review.status === "confirmed" ? "eye" : "eye-off"} size={12} />
              {review.status === "confirmed" ? "Visto" : "No ubicable"} · {review.reviewerName} · {formatClockTime(review.reviewedAt)}
            </span>
          ) : (
            <span className="tag is-pending">Pendiente</span>
          )}
          {!review && viewers.length > 0 && (
            <span className="tag is-viewed">
              <Icon name="eye" size={12} />
              Abierto · {viewers.map((viewer: EventViewer) => viewer.userName).join(", ")}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

interface ToggleRowProps {
  label: string;
  meta?: string;
  isChecked: boolean;
  onChange: (isChecked: boolean) => void;
}

// A labelled on/off switch, also used by the sidebar.
export function ToggleRow({ label, meta, isChecked, onChange }: ToggleRowProps): ReactElement {
  return (
    <label className="toggle-row">
      <span className="grow">{label}</span>
      {meta && <span className="meta">{meta}</span>}
      <span className="switch">
        <input type="checkbox" checked={isChecked} onChange={(changeEvent) => onChange(changeEvent.target.checked)} />
        <span />
      </span>
    </label>
  );
}
