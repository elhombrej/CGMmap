// Shared data shapes used by the React client (src/), the local development server (server/)
// and, in plain JavaScript, the Apps Script backend (apps-script/Code.gs). The backend tracks
// accidents and stopped vehicles for 24 hours; the client polls it and renders these shapes.

// A latitude/longitude pair in the order Leaflet expects.
export type LatitudeLongitude = [number, number];

// The two kinds of Waze reports that are tracked, blink on the map and can be reviewed.
export type PriorityEventKind = "accident" | "stopped";

// What an operator found when they looked for the event on the cameras.
export type ReviewStatus = "confirmed" | "not_found";

// One alert point from the Waze partner feed, already normalised by shared/wazeParser.ts.
export interface WazeAlertFeature {
  identifier: string;
  alertType: string;
  alertSubtype: string;
  label: string;
  iconName: string;
  color: string;
  street: string;
  city: string;
  description: string;
  coordinates: LatitudeLongitude;
  publishedAt: number;
  reliability: number;
  confidence: number;
  thumbsUpCount: number;
  // Direction the reporting driver was travelling, in degrees (0 = north, 90 = east), from Waze's "magvar".
  heading: number | null;
  // Waze road class (1 street, 2 primary street, 3 freeway, 4 ramp, 6 primary highway, 7 minor highway), 0 if unknown.
  roadType: number;
  priorityKind: PriorityEventKind | null;
  // Browser only (src/waze/eventGroups.ts): how many reports this pin stands for when similar ones were combined.
  reportCount?: number;
}

// A congestion line or an irregularity line from the Waze feed.
export interface WazeLineFeature {
  identifier: string;
  layer: "jams" | "irregularities";
  name: string;
  color: string;
  street: string;
  city: string;
  coordinates: LatitudeLongitude[];
  details: Array<[string, string]>;
  // When Waze first reported the jam (0 when unknown), used as "Fecha inicio" in the copied row.
  publishedAt: number;
}

// The latest parsed Waze feed (parsed in the browser by shared/wazeParser.ts).
export interface WazeSnapshot {
  fetchedAt: number;
  alerts: WazeAlertFeature[];
  lines: WazeLineFeature[];
  errorMessage: string | null;
}

// Who reviewed an event, what they found and when.
export interface EventReview {
  status: ReviewStatus;
  reviewerName: string;
  reviewedAt: number;
}

// Someone who opened the event's popup. The first time each person opens it is kept, and the map
// draws a light blue ring around events that were opened but not yet marked "Visto" / "No ubicable".
export interface EventViewer {
  userName: string;
  viewedAt: number;
}

// A note an operator left on an event.
export interface EventComment {
  userName: string;
  text: string;
  createdAt: number;
}

// An accident or stopped vehicle that the backend keeps for 24 hours
// after it was last seen in the feed. This is both the "active" list and the shared history.
export interface TrackedEvent {
  identifier: string;
  kind: PriorityEventKind;
  label: string;
  iconName: string;
  color: string;
  street: string;
  city: string;
  description: string;
  coordinates: LatitudeLongitude;
  publishedAt: number;
  firstSeenAt: number;
  lastSeenAt: number;
  isActive: boolean;
  endedAt: number | null;
  review: EventReview | null;
  // Optional because events stored before this field existed do not have it.
  viewers?: EventViewer[];
  comments?: EventComment[];
  // Where an operator dragged the point to ("Reubicar"): the true place of the incident. Waze reports of the same kind
  // near it are treated as the same incident, and the map draws the event here instead of at `coordinates`.
  validatedCoordinates?: LatitudeLongitude | null;
  validatedBy?: string;
  validatedAt?: number;
  // Browser only (src/waze/eventGroups.ts): every report of the group this event stands for, itself included.
  memberIdentifiers?: string[];
  // Browser only: `memberIdentifiers` plus the remembered reports of the incident that already left the feed.
  incidentIdentifiers?: string[];
}

// What an operator says about an Omnia controller: "Encendido" (green ring) or "Apagado" (red ring).
export type ControllerMarkStatus = "on" | "off";

// The shared mark of one controller. It never expires: it stays until someone changes or removes it.
// `status` is null while the controller was only opened (light blue ring); then `userName` is "" and `markedAt` 0.
export interface ControllerMark {
  status: ControllerMarkStatus | null;
  userName: string;
  markedAt: number;
  viewers: EventViewer[];
}

// "view" records who opened the controller's popup; "clear" removes the whole mark.
export type ControllerMarkChange = ControllerMarkStatus | "view" | "clear";

// Body of the controller mark POST, and its answer (every mark by Omnia controller id, or an error message).
export interface ControllerMarkRequest {
  action: "controllerMark";
  controllerIdentifier: string;
  change: ControllerMarkChange;
  userName: string;
}

export interface ControllerMarkResponse {
  controllerMarks?: Record<string, ControllerMark>;
  serverTime?: number;
  error?: string;
}

// Answer to GET ?src=state (Apps Script in production, server/index.ts locally). Polled every 5 seconds.
export interface SharedStateResponse {
  events?: TrackedEvent[];
  onlineUserNames?: string[];
  // By Omnia controller id. Missing when the backend is older than the marks.
  controllerMarks?: Record<string, ControllerMark>;
  serverTime?: number;
  error?: string;
}

// Body of the review POST, and its answer (the whole updated list, or an error message).
export interface ReviewRequest {
  action: "review";
  eventIdentifier: string;
  status: ReviewStatus | null;
  userName: string;
}

// Body of the "opened" POST, sent once per person when they open a tracked event's popup.
// The answer has the same shape as a review answer.
export interface ViewRequest {
  action: "view";
  eventIdentifier: string;
  userName: string;
}

export interface CommentRequest {
  action: "comment";
  eventIdentifier: string;
  text: string;
  userName: string;
}

// Body of the relocation POST: the corrected point of an event, or null to go back to where Waze put it.
export interface RelocateRequest {
  action: "relocate";
  eventIdentifier: string;
  coordinates: LatitudeLongitude | null;
  userName: string;
}

export interface ReviewResponse {
  events?: TrackedEvent[];
  serverTime?: number;
  error?: string;
}

// The travel-times table returned by the Apps Script backend (one value per route per 15 minutes).
export interface TravelTimeColumn {
  code: string;
  // "Matutino" or "Vespertino": the shift whose publishing this route feeds (apps-script/TravelTimes.gs,
  // TT_ROUTES). Missing in tables built before the morning routes were added; those are all evening routes.
  shift?: string;
  identifier?: number;
  name: string;
  values: Array<number | null>;
  error?: string;
}

export interface TravelTimeTable {
  day: string;
  generatedAt: number;
  slotMinutes: number;
  columns: TravelTimeColumn[];
}
