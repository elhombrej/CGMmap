// "Líneas de transporte": the click lookup for the IMM bus-route layer drawn by src/map/MapView.tsx.
// The layer is a WMS image, so a click asks the same GeoServer which routes pass under that pixel (GetFeatureInfo).
// App holds the answer as a `TransportHit` and FeaturePopup.tsx's TransportPopup shows it in the detail drawer.

import L from "leaflet";
import type { LatitudeLongitude } from "../../shared/types";
import { recordDiagnostic } from "../diagnosticLog";

export const TRANSPORT_WMS_URL: string = "https://intranet.imm.gub.uy/app/geoserver/ows";
export const TRANSPORT_WMS_LAYER: string = "mapstore-tematicas:vyt_v_uptu_lsv";

// One route variant under the click: a line (for example "103"), its sub-line code and where it goes.
export interface TransportRoute {
  lineName: string;
  subLineCode: string;
  routeDescription: string;
  // Ascending or descending, as the IMM writes it.
  directionDescription: string;
}

// What the last click on the layer found. `isLoading` is true until the GeoServer answers; `errorMessage` is set
// when it could not be read (outside the IMM network, for example).
export interface TransportHit {
  coordinates: LatitudeLongitude;
  routes: TransportRoute[];
  isLoading: boolean;
  errorMessage: string;
}

// Builds the GetFeatureInfo address for a click, the same way Leaflet's own WMS layer builds its tile requests:
// the whole visible map in Web Mercator is the image, and the click pixel is I/J. `buffer` widens the hit to a few
// pixels so a thin route line is easy to hit.
export function transportInfoUrl(map: L.Map, point: L.Point): string {
  const size: L.Point = map.getSize();
  const northWest: L.Point = L.CRS.EPSG3857.project(map.containerPointToLatLng([0, 0]));
  const southEast: L.Point = L.CRS.EPSG3857.project(map.containerPointToLatLng(size));
  const parameters: Record<string, string> = {
    service: "WMS",
    version: "1.3.0",
    request: "GetFeatureInfo",
    layers: TRANSPORT_WMS_LAYER,
    query_layers: TRANSPORT_WMS_LAYER,
    styles: "",
    crs: "EPSG:3857",
    bbox: [northWest.x, southEast.y, southEast.x, northWest.y].join(","),
    width: String(Math.round(size.x)),
    height: String(Math.round(size.y)),
    i: String(Math.round(point.x)),
    j: String(Math.round(point.y)),
    info_format: "application/json",
    feature_count: "50",
    buffer: "8",
  };
  return `${TRANSPORT_WMS_URL}?${new URLSearchParams(parameters).toString()}`;
}

// Same GetFeatureInfo question for a bare point, with no map on screen: a small square around the point stands in
// for the visible map (about 12 m a side per pixel at 1:1 would be too tight, so the square is 100 m and 100 px wide).
// `reachMeters` is how far from the point a route may be, and `maximumRoutes` how many it answers.
export function transportInfoUrlForPoint(coordinates: LatitudeLongitude, reachMeters: number = 8, maximumRoutes: number = 50): string {
  const center: L.Point = L.CRS.EPSG3857.project(L.latLng(coordinates[0], coordinates[1]));
  const halfSideMeters: number = 50;
  const parameters: Record<string, string> = {
    service: "WMS",
    version: "1.3.0",
    request: "GetFeatureInfo",
    layers: TRANSPORT_WMS_LAYER,
    query_layers: TRANSPORT_WMS_LAYER,
    styles: "",
    crs: "EPSG:3857",
    bbox: [center.x - halfSideMeters, center.y - halfSideMeters, center.x + halfSideMeters, center.y + halfSideMeters].join(","),
    width: "100",
    height: "100",
    i: "50",
    j: "50",
    info_format: "application/json",
    feature_count: String(maximumRoutes),
    buffer: String(reachMeters),
  };
  return `${TRANSPORT_WMS_URL}?${new URLSearchParams(parameters).toString()}`;
}

interface TransportFeatureProperties {
  desc_linea?: string;
  cod_sublinea?: string | number;
  desc_sublinea?: string;
  desc_variante?: string;
}

// Reads the GeoServer's JSON answer into routes, one per line and sub-line, sorted by line name.
export async function fetchTransportRoutes(url: string): Promise<TransportRoute[]> {
  const response: Response = await fetch(url);
  if (!response.ok) throw new Error(`El servidor de la IM respondió ${response.status}`);
  const body: { features?: Array<{ properties?: TransportFeatureProperties }> } = await response.json();
  const seenKeys: Set<string> = new Set();
  const routes: TransportRoute[] = [];
  for (const feature of body.features ?? []) {
    const properties: TransportFeatureProperties = feature.properties ?? {};
    const route: TransportRoute = {
      lineName: String(properties.desc_linea ?? "").trim(),
      subLineCode: String(properties.cod_sublinea ?? "").trim(),
      routeDescription: String(properties.desc_sublinea ?? "").trim(),
      directionDescription: String(properties.desc_variante ?? "").trim(),
    };
    const key: string = `${route.lineName}|${route.subLineCode}|${route.directionDescription}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    routes.push(route);
  }
  return routes.sort((first: TransportRoute, second: TransportRoute) => first.lineName.localeCompare(second.lineName, "es", { numeric: true }));
}

// One route variant that passes by a point, with the path it follows on the map in travel order.
export interface TransportRoutePath {
  lineName: string;
  // The city's code of the variant, which the live bus feed also gives; "" when the layer does not say.
  variantCode: string;
  // Empty when the server answers without the drawing.
  path: LatitudeLongitude[];
}

interface TransportRouteFeature {
  properties?: Record<string, unknown>;
  geometry?: { type?: string; coordinates?: unknown } | null;
}

// Inverse of the UTM projection, zone 21 south, which is how the Intendencia stores its layers.
function fromUtmZone21South(easting: number, northing: number): LatitudeLongitude {
  const semiMajorAxis: number = 6378137;
  const eccentricitySquared: number = 0.00669438;
  const scaleFactor: number = 0.9996;
  const secondEccentricitySquared: number = eccentricitySquared / (1 - eccentricitySquared);
  const meridianArc: number = (northing - 10000000) / scaleFactor;
  const rectifyingLatitude: number = meridianArc / (semiMajorAxis * (1 - eccentricitySquared / 4 - (3 * eccentricitySquared ** 2) / 64));
  const ratio: number = (1 - Math.sqrt(1 - eccentricitySquared)) / (1 + Math.sqrt(1 - eccentricitySquared));
  const footLatitude: number = rectifyingLatitude + ((3 * ratio) / 2 - (27 * ratio ** 3) / 32) * Math.sin(2 * rectifyingLatitude) + ((21 * ratio ** 2) / 16) * Math.sin(4 * rectifyingLatitude);
  const sine: number = Math.sin(footLatitude);
  const cosine: number = Math.cos(footLatitude);
  const tangentSquared: number = Math.tan(footLatitude) ** 2;
  const curvature: number = secondEccentricitySquared * cosine ** 2;
  const normalRadius: number = semiMajorAxis / Math.sqrt(1 - eccentricitySquared * sine ** 2);
  const meridianRadius: number = (semiMajorAxis * (1 - eccentricitySquared)) / (1 - eccentricitySquared * sine ** 2) ** 1.5;
  const offset: number = (easting - 500000) / (normalRadius * scaleFactor);
  const latitude: number = footLatitude - ((normalRadius * Math.tan(footLatitude)) / meridianRadius) * (offset ** 2 / 2 - ((5 + 3 * tangentSquared + 10 * curvature) * offset ** 4) / 24);
  const longitude: number = (offset - ((1 + 2 * tangentSquared + curvature) * offset ** 3) / 6) / cosine;
  return [(latitude * 180) / Math.PI, -57 + (longitude * 180) / Math.PI];
}

// The server may answer in degrees, in Web Mercator or in its own UTM zone, and not always says which. Around
// Montevideo the three have very different sizes, so the numbers themselves tell.
function toLatitudeLongitude([first, second]: number[]): LatitudeLongitude {
  if (Math.abs(first) <= 180 && Math.abs(second) <= 180) return [Math.max(first, second), Math.min(first, second)]; // latitude is about -34, longitude about -56
  if (first < 0) {
    const position: L.LatLng = L.CRS.EPSG3857.unproject(L.point(first, second));
    return [position.lat, position.lng];
  }
  return fromUtmZone21South(first, second);
}

// The routes that pass by a point, with their paths. src/busCameras/useBusCameras.ts uses them to tell which buses
// are on their way to an incident, and to draw the route of a bus. `reachMeters` is how far a route may pass.
export async function fetchTransportRoutePaths(coordinates: LatitudeLongitude, reachMeters: number = 25): Promise<TransportRoutePath[]> {
  const response: Response = await fetch(transportInfoUrlForPoint(coordinates, reachMeters, 300));
  if (!response.ok) throw new Error(`El servidor de la IM respondió ${response.status}`);
  const body: { features?: TransportRouteFeature[] } = await response.json();
  const features: TransportRouteFeature[] = body.features ?? [];
  // For the dev site's log: the shape of the answer, which could not be seen while this was written.
  const sample: TransportRouteFeature | undefined = features[0];
  recordDiagnostic(
    `recorridos por el punto: ${features.length}; campos: ${Object.keys(sample?.properties ?? {}).join(", ")}; geometría: ${sample?.geometry?.type ?? "ninguna"} ${JSON.stringify(sample?.geometry?.coordinates ?? "").slice(0, 60)}`,
  );
  return features.map(({ properties = {}, geometry }: TransportRouteFeature) => {
    const parts: number[][][] = (geometry?.type === "MultiLineString" ? geometry.coordinates : geometry?.type === "LineString" ? [geometry.coordinates] : []) as number[][][];
    return {
      lineName: String(properties.desc_linea ?? "").trim(),
      variantCode: String(properties.cod_variante ?? properties.cod_varian ?? "").trim(),
      path: parts.flat().map(toLatitudeLongitude),
    };
  });
}

// The codes of the route variants that pass by a point, for src/waze/useBusStreetNotices.ts. The first try asks only for
// the code, because the drawings of all the routes of an avenue are heavy; if the server does not take that, the second
// asks for everything.
export async function fetchTransportVariantCodes(coordinates: LatitudeLongitude, reachMeters: number = 25): Promise<string[]> {
  const url: string = transportInfoUrlForPoint(coordinates, reachMeters, 300);
  const readCodes = async (address: string): Promise<string[]> => {
    const response: Response = await fetch(address, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`El servidor de la IM respondió ${response.status}`);
    const body: { features?: TransportRouteFeature[] } = await response.json();
    const codes: string[] = (body.features ?? []).map(({ properties }: TransportRouteFeature) => String(properties?.cod_variante ?? properties?.cod_varian ?? "").trim());
    if (codes.length && !codes.some(Boolean)) throw new Error("los recorridos llegaron sin código");
    return [...new Set(codes.filter(Boolean))];
  };
  return readCodes(`${url}&propertyName=cod_variante`).catch(() => readCodes(url));
}

// Whether this browser can reach the IM's GeoServer, which only resolves inside the Intendencia's network. A
// no-cors request is enough: it settles when the server answers (the body stays unreadable) and fails when the
// name does not resolve or the connection is refused. App hides the "Líneas de transporte" switch when it fails.
export async function canReachTransportServer(): Promise<boolean> {
  const abortController: AbortController = new AbortController();
  const timeoutHandle: number = window.setTimeout(() => abortController.abort(), 6000);
  try {
    await fetch(`${TRANSPORT_WMS_URL}?service=WMS&request=GetCapabilities&version=1.3.0`, { mode: "no-cors", signal: abortController.signal });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeoutHandle);
  }
}
