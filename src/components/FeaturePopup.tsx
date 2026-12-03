// Content of the single map popup. src/App.tsx builds the right variant for the current
// MapSelection and src/map/MapView.tsx renders it inside the Leaflet popup through a portal.
//
// For accidents and stopped vehicles the popup shows two shared actions, "Visto" (found on camera)
// and "No ubicable" (cannot be found). Clicking one calls `onReview`, which App forwards to the
// backend through useSharedState; the backend stores who did it for 24 hours and every user sees it on their next poll (about 5 s).
// The popup also lists who opened the event ("Abierto por"); App records the opening through useSharedState.sendView.

import type { ReactElement } from "react";
import type { EventViewer, ReviewStatus, TrackedEvent, WazeAlertFeature, WazeLineFeature } from "../../shared/types";
import type { CameraFeature } from "../map/parseKml";
import type { ResolvedPlace } from "../geocoding/ideUruguay";
import type { ViaPublicaWork } from "../viaPublica/viaPublica";
import { CAMERA_COLOR, type PinRingState } from "../map/mapLayers";
import { Icon } from "../icons";
import { copyPlainText, describeEvent, formatClockTime, formatTimeAgo } from "../format";

interface PopupHeaderProps {
  iconName: string;
  color: string;
  title: string;
  eyebrow: string;
  // Ring around the badge, the same states as the map pin (see PinRingState in src/map/mapLayers.ts).
  ringState?: PinRingState;
}

// Round badge plus eyebrow and title, shared by every popup variant.
function PopupHeader({ iconName, color, title, eyebrow, ringState = null }: PopupHeaderProps): ReactElement {
  const ringClass: string =
    ringState === "confirmed" ? "is-confirmed" : ringState === "not_found" ? "is-not-found" : ringState === "viewed" ? "is-viewed" : "";
  return (
    <div className="popup-head">
      <span className={`event-badge ${ringClass}`} style={{ ["--pin-color" as string]: color }}>
        <Icon name={iconName} size={16} strokeWidth={2} />
      </span>
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <div className="popup-title">{title}</div>
      </div>
    </div>
  );
}

// Two-column label/value table that skips empty values.
function DetailTable({ rows }: { rows: Array<[string, string]> }): ReactElement | null {
  const filledRows: Array<[string, string]> = rows.filter(([, value]) => value !== "" && value !== "0");
  if (!filledRows.length) return null;
  return (
    <table className="popup-table">
      <tbody>
        {filledRows.map(([label, value]) => (
          <tr key={label}>
            <td>{label}</td>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Who opened this event, in the order they first opened it. Shared through the backend like the reviews.
function ViewersLine({ viewers }: { viewers: EventViewer[] }): ReactElement | null {
  if (viewers.length === 0) return null;
  return (
    <div className="viewers-line">
      <Icon name="eye" size={14} />
      <span>
        <span className="viewers-label">Abierto por</span>{" "}
        {viewers.map((viewer: EventViewer, viewerIndex: number) => (
          <span key={viewer.userName}>
            {viewerIndex > 0 && ", "}
            <strong>{viewer.userName}</strong> <span className="muted">{formatClockTime(viewer.viewedAt)}</span>
          </span>
        ))}
      </span>
    </div>
  );
}

interface ReviewSectionProps {
  trackedEvent: TrackedEvent | undefined;
  isOnline: boolean;
  onReview: (eventIdentifier: string, status: ReviewStatus | null) => void;
}

// The shared "Visto / No ubicable" block. Once reviewed it shows who did it, and anyone can undo it.
function ReviewSection({ trackedEvent, isOnline, onReview }: ReviewSectionProps): ReactElement {
  if (!trackedEvent) return <p className="small muted">Cargando estado compartido…</p>;
  const review = trackedEvent.review;
  if (review) {
    const isConfirmed: boolean = review.status === "confirmed";
    return (
      <>
        <div className={`review-banner ${isConfirmed ? "is-confirmed" : "is-not-found"}`}>
          <Icon name={isConfirmed ? "eye" : "eye-off"} size={18} />
          <div>
            <div>
              <strong>{isConfirmed ? "Visto" : "No ubicable"}</strong> por {review.reviewerName}
            </div>
            <div className="small muted">
              {formatClockTime(review.reviewedAt)} · {formatTimeAgo(review.reviewedAt)}
            </div>
          </div>
        </div>
        <div className="popup-actions">
          <button className="text-link" disabled={!isOnline} onClick={() => onReview(trackedEvent.identifier, null)}>
            Deshacer
          </button>
          <span style={{ flex: 1 }} />
          <button
            className="text-link"
            disabled={!isOnline}
            onClick={() => onReview(trackedEvent.identifier, isConfirmed ? "not_found" : "confirmed")}
          >
            Cambiar a {isConfirmed ? "no ubicable" : "visto"}
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="popup-actions">
        <button className="button review-button is-confirm" disabled={!isOnline} onClick={() => onReview(trackedEvent.identifier, "confirmed")}>
          <Icon name="eye" size={16} /> Visto
        </button>
        <button className="button review-button is-not-found" disabled={!isOnline} onClick={() => onReview(trackedEvent.identifier, "not_found")}>
          <Icon name="eye-off" size={16} /> No ubicable
        </button>
      </div>
      {!isOnline && <p className="small" style={{ color: "var(--adg-danger)", margin: "8px 0 0" }}>Sin conexión con el servidor.</p>}
    </>
  );
}

interface AlertPopupProps {
  alert: WazeAlertFeature | undefined;
  trackedEvent: TrackedEvent | undefined;
  isOnline: boolean;
  onReview: (eventIdentifier: string, status: ReviewStatus | null) => void;
}

// A Waze report. Priority reports (accident, stopped vehicle) also get the shared review block.
// `alert` is undefined when the popup was opened from the history for an event that already left the feed.
export function AlertPopup({ alert, trackedEvent, isOnline, onReview }: AlertPopupProps): ReactElement | null {
  const source = alert ?? trackedEvent;
  if (!source) return null;
  const isPriority: boolean = Boolean(alert?.priorityKind ?? trackedEvent);
  const viewers: EventViewer[] = trackedEvent?.viewers ?? [];
  const ringState: PinRingState = trackedEvent?.review?.status ?? (viewers.length > 0 ? "viewed" : null);
  const eyebrow: string = trackedEvent
    ? trackedEvent.isActive
      ? `${trackedEvent.kind === "accident" ? "Accidente" : "Vehículo detenido"} · activo`
      : `Terminó ${formatTimeAgo(trackedEvent.endedAt ?? trackedEvent.lastSeenAt)}`
    : "Reporte Waze";
  return (
    <div className="popup">
      <PopupHeader iconName={source.iconName} color={source.color} title={describeEvent(source)} eyebrow={eyebrow} ringState={ringState} />
      <DetailTable
        rows={[
          ["Calle", source.street],
          ["Ciudad", source.city],
          ["Descripción", source.description],
          ["Publicado", source.publishedAt ? `${formatClockTime(source.publishedAt)} · ${formatTimeAgo(source.publishedAt)}` : ""],
          ["Confiabilidad", alert ? `${alert.reliability}/10` : ""],
          ["Votos", alert ? String(alert.thumbsUpCount) : ""],
        ]}
      />
      {isPriority && <ViewersLine viewers={viewers} />}
      {isPriority && <ReviewSection trackedEvent={trackedEvent} isOnline={isOnline} onReview={onReview} />}
    </div>
  );
}

// A street work or closure from "Actividad en vía pública" (src/viaPublica/viaPublica.ts): where, how
// much of the street, when, why, who to call, and the permit's full text. Phone numbers are tel: links.
export function WorkPopup({ work }: { work: ViaPublicaWork | undefined }): ReactElement | null {
  if (!work) return null;
  return (
    <div className="popup">
      <PopupHeader iconName="construction" color={work.color} title={work.streets} eyebrow={`Vía pública · ${work.kindLabel}`} />
      <DetailTable
        rows={[
          ["Estado", work.stateLabel],
          ["Fechas", work.dateText],
          ["Motivo", work.reasonLabel],
          ["Empresa", work.companyName],
          ["Referente", work.contactName],
          ["Solicitud", work.requestNumber],
        ]}
      />
      {work.phoneNumbers.length > 0 && (
        <div className="work-phones">
          {work.phoneNumbers.map((phone: string) => (
            <a key={phone} className="text-link" href={`tel:${phone.replace(/[^\d+]/g, "")}`}>
              {phone}
            </a>
          ))}
        </div>
      )}
      {work.description && <div className="popup-html work-description">{work.description}</div>}
    </div>
  );
}

// A congestion or irregularity line.
export function LinePopup({ line }: { line: WazeLineFeature | undefined }): ReactElement | null {
  if (!line) return null;
  return (
    <div className="popup">
      <PopupHeader iconName={line.layer === "jams" ? "turtle" : "route"} color={line.color} title={line.street || line.name} eyebrow={line.layer === "jams" ? "Congestión" : "Irregularidad"} />
      <DetailTable rows={[["Ciudad", line.city], ...line.details]} />
    </div>
  );
}

// A CCTV camera from My Maps, with a button to copy its name for the video system.
export function CameraPopup({ camera, onCopied }: { camera: CameraFeature | undefined; onCopied: (message: string, isOk: boolean) => void }): ReactElement | null {
  if (!camera) return null;
  return (
    <div className="popup">
      <PopupHeader iconName="cctv" color={CAMERA_COLOR} title={camera.name} eyebrow={camera.layerName} />
      <DetailTable rows={camera.extraFields} />
      {/* The description is sanitised in parseKml.ts before it gets here. */}
      {camera.descriptionHtml && <div className="popup-html" dangerouslySetInnerHTML={{ __html: camera.descriptionHtml }} />}
      <div className="popup-actions">
        <button
          className="button"
          onClick={async () => {
            const isCopied: boolean = await copyPlainText(camera.name);
            onCopied(isCopied ? `Copiado: ${camera.name}` : "No se pudo copiar", isCopied);
          }}
        >
          <Icon name="copy" size={14} /> Copiar nombre
        </button>
      </div>
    </div>
  );
}

// One camera near a searched place, with its distance.
export interface NearbyCamera {
  camera: CameraFeature;
  distanceMeters: number;
}

interface PlacePopupProps {
  place: ResolvedPlace | null;
  nearbyCameras: NearbyCamera[];
  onPickCamera: (camera: CameraFeature) => void;
  onClear: () => void;
}

// The place picked in the top-bar search (src/components/GlobalSearch.tsx): its name, the closest
// cameras (clicking one opens it through App's pickCamera) and a button that removes the pin.
export function PlacePopup({ place, nearbyCameras, onPickCamera, onClear }: PlacePopupProps): ReactElement | null {
  if (!place) return null;
  return (
    <div className="popup">
      <PopupHeader iconName={place.streetLines.length ? "route" : "map-pin"} color="#121212" title={place.title} eyebrow={place.subtitle} />
      <div className="eyebrow" style={{ marginTop: 12 }}>Cámaras cercanas</div>
      {nearbyCameras.length === 0 ? (
        <p className="small muted">No hay cámaras a menos de 1 km.</p>
      ) : (
        <ul className="nearby-cameras">
          {nearbyCameras.map(({ camera, distanceMeters }: NearbyCamera) => (
            <li key={camera.identifier}>
              <button className="nearby-camera" onClick={() => onPickCamera(camera)}>
                <span className="camera-suggestion-mark" aria-hidden="true" />
                <span className="grow">{camera.name}</span>
                <span className="small muted">{distanceMeters < 1000 ? `${Math.round(distanceMeters / 10) * 10} m` : `${(distanceMeters / 1000).toFixed(1)} km`}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="popup-actions">
        <button className="text-link" onClick={onClear}>
          Quitar del mapa
        </button>
      </div>
    </div>
  );
}
