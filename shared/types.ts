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
  // Only on congestions: the numbers behind `details`, for the notices of slow traffic. A null speed is unknown.
  jam?: { level: number; delaySeconds: number; speedKmh: number | null; lengthMeters: number };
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
  // Direction the reporting driver was travelling (WazeAlertFeature); missing in events stored before this field existed.
  heading?: number | null;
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
  // "Retirado" by an operator, while Waze may still list it. The browser then treats it as ended (useSharedState.ts).
  solvedAt?: number;
  solvedBy?: string;
  // When and by whom it was last published on X ("Publicar" in "Detalle").
  postedAt?: number;
  postedBy?: string;
  // The kind an operator gave it ("Cambiar a…"), which counts over Waze's `kind` (src/waze/incidentKind.ts).
  correctedKind?: PriorityEventKind;
  correctedBy?: string;
  correctedAt?: number;
  // Where it was when the operator changed it; the backend gives the kind to later reports of the incident around it.
  correctedOrigin?: LatitudeLongitude;
  // Browser only: Waze's kind, when `kind` already is the operator's different one.
  wazeKind?: PriorityEventKind;
  // Browser only (src/waze/eventGroups.ts): every report of the group this event stands for, itself included.
  memberIdentifiers?: string[];
  // Browser only: `memberIdentifiers` plus the remembered reports of the incident that already left the feed.
  incidentIdentifiers?: string[];
}

// What an operator says about an Omnia controller. "viewed" is recorded when someone opens it: a light blue ring until
// it is marked "on" (green) or "off" (red). Kept by the backend until someone changes or removes it, or until the failure
// it was made for is over (findOutdatedControllerMarks in src/controllers/controllerMarks.ts).
export type ControllerMarkState = "on" | "off" | "viewed";

export interface ControllerMark {
  state: ControllerMarkState;
  userName: string;
  markedAt: number;
  // What Omnia reported when the mark was made ("On", "Sin Info", ...). Missing in marks from before 2.87.0.
  status?: string;
}

// Every mark, by Omnia controller id.
export type ControllerMarks = Record<string, ControllerMark>;

// An "on" or "off" of today whose failure is over. Shown as information, never as the state of the controller.
export interface PastControllerMark extends ControllerMark {
  clearedAt: number;
}

// The earlier marks of today by Omnia controller id, oldest first.
export type ControllerMarkHistory = Record<string, PastControllerMark[]>;

// One mark whose failure is over. `markedAt` tells it from a newer mark on the same controller.
export interface OutdatedControllerMark {
  controllerIdentifier: string;
  markedAt: number;
}

// Body of the POST that takes outdated marks off for everyone; the answer is a ControllerMarkResponse.
export interface ControllerMarkResetRequest {
  action: "controllerMarkReset";
  marks: OutdatedControllerMark[];
}

// Body of the controller mark POST; a null state removes the mark. The answer carries the whole updated list.
export interface ControllerMarkRequest {
  action: "controllerMark";
  controllerIdentifier: string;
  state: ControllerMarkState | null;
  // Omnia's status of the controller at the moment of the click.
  status: string | undefined;
  userName: string;
}

export interface ControllerMarkResponse {
  controllerMarks?: ControllerMarks;
  controllerMarkHistory?: ControllerMarkHistory;
  serverTime?: number;
  error?: string;
}

// ---- The "Reporte de tránsito" document (apps-script/DayReport.gs, src/dayReport/) ----

// An accident or stopped vehicle that an operator opened or marked today, kept until the day ends.
export interface DayReportEvent {
  kind: PriorityEventKind;
  label: string;
  street: string;
  description: string;
  coordinates: LatitudeLongitude;
  // Direction the reporting driver was travelling, as in WazeAlertFeature; missing or null when unknown.
  heading?: number | null;
  startedAt: number;
  endedAt: number | null;
  // An operator marked it as gone: a later report there is another incident.
  isSolved?: boolean;
  review: EventReview | null;
  // The first operator who opened it, "" when nobody did.
  openedBy: string;
  // The newest comment of the operators, "" without any.
  comment: string;
}

// A controller that Omnia reported off or flashing today. `until` is null while it still is.
export interface DayReportController {
  number: string;
  corner: string;
  status: string;
  since: number;
  until: number | null;
}

export type DayReportSection = "trafficLights" | "accidents" | "observations" | "travelTimes";

// What the operators changed in one row of the document. "added" and "removed" put the row in or out, "edited" only
// rewrites it. `place` and `detail` are there only when an operator wrote or chose them.
export interface DayReportEdit {
  state: "added" | "removed" | "edited";
  section: DayReportSection;
  place?: string;
  detail?: string;
  userName?: string;
  editedAt?: number;
}

// Answer to GET ?src=dayreport and to the edit POST. Each group goes by key (event, controller or row).
export interface DayReportResponse {
  day: string;
  events: Record<string, DayReportEvent>;
  controllers: Record<string, DayReportController>;
  edits: Record<string, DayReportEdit>;
  serverTime: number;
  error?: string;
}

// Body of the edit POST; a null edit forgets what was changed in that row.
export interface DayReportEditRequest {
  action: "dayReportEdit";
  day: string;
  key: string;
  edit: DayReportEdit | null;
  userName: string;
}

// ---- The vote for the application's name (apps-script/NameVote.gs, src/nameVote/) ----

// A proposed name with the people who voted for it. Who proposed it is not stored.
export interface NameVoteOption {
  identifier: string;
  name: string;
  voterNames: string[];
}

// Answer to GET ?src=namevote and to both POSTs below.
export interface NameVoteResponse {
  options?: NameVoteOption[];
  serverTime?: number;
  error?: string;
}

// A person's only vote; a null option takes it back.
export interface NameVoteRequest {
  action: "nameVote";
  optionIdentifier: string | null;
  userName: string;
}

export interface NameVoteOptionRequest {
  action: "nameVoteOption";
  name: string;
}

// Answer to GET ?src=state (Apps Script in production, server/index.ts locally). Polled every 5 seconds.
export interface SharedStateResponse {
  events?: TrackedEvent[];
  // Missing while the published script predates the controller marks.
  controllerMarks?: ControllerMarks;
  controllerMarkHistory?: ControllerMarkHistory;
  onlineUserNames?: string[];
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

// Body of the "Retirado" POST: every report of one incident is over, or (isSolved false) that is taken back.
export interface SolveRequest {
  action: "solve";
  eventIdentifiers: string[];
  isSolved: boolean;
  userName: string;
}

// Body of the "Cambiar a…" POST: every report of one incident is of this kind, whatever Waze says.
export interface ChangeKindRequest {
  action: "changeKind";
  eventIdentifiers: string[];
  kind: PriorityEventKind;
  userName: string;
}

// Body of the POST sent when an operator publishes an incident on X: every report of it gets the mark.
export interface PostedRequest {
  action: "posted";
  eventIdentifiers: string[];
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
  // When Acyclica measured this route for the last time that day; null without readings. Missing in the answer of an older server.
  lastReadingAt?: number | null;
  error?: string;
}

export interface TravelTimeTable {
  day: string;
  generatedAt: number;
  slotMinutes: number;
  columns: TravelTimeColumn[];
}
