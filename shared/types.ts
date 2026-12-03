// Shared data shapes used by both the Node server (server/) and the React client (src/).
// The server parses the Waze feed, tracks accidents and stopped vehicles for 24 hours and
// broadcasts these shapes over the WebSocket; the client renders them on the map and in the drawers.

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
  priorityKind: PriorityEventKind | null;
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
}

// The latest parsed Waze feed that the server polls once for every connected user.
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

// An accident or stopped vehicle that the server keeps in the shared cache for 24 hours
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
}

// Messages the server sends to every client over the WebSocket.
export type ServerMessage =
  | { type: "snapshot"; waze: WazeSnapshot | null; events: TrackedEvent[]; onlineUserNames: string[] }
  | { type: "waze"; waze: WazeSnapshot }
  | { type: "events"; events: TrackedEvent[]; newEventIdentifiers: string[] }
  | { type: "presence"; onlineUserNames: string[] }
  | { type: "error"; message: string };

// Messages a client sends to the server over the WebSocket.
export type ClientMessage =
  | { type: "hello"; userName: string }
  | { type: "review"; eventIdentifier: string; status: ReviewStatus | null };

// The travel-times table returned by the Apps Script backend (one value per route per 15 minutes).
export interface TravelTimeColumn {
  code: string;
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
