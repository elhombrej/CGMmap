// Loads the CCTV camera layer from Google My Maps (through the Apps Script backend, see src/api.ts) and turns
// the KML/KMZ into plain camera records. src/App.tsx calls `loadCameras` once when the page opens
// (My Maps is refreshed every time the map is opened, so there is no manual refresh button) and
// hands the result to src/map/MapView.tsx, which draws one small slate pin per camera.

import JSZip from "jszip";
import type { LatitudeLongitude } from "../../shared/types";
import { buildApiUrl } from "../api";
import { recordDiagnostic } from "../diagnosticLog";

export interface CameraFeature {
  identifier: string;
  name: string;
  layerName: string;
  coordinates: LatitudeLongitude;
  descriptionHtml: string;
  extraFields: Array<[string, string]>;
}

// KMZ is a zip file that starts with "PK"; plain KML is UTF-8 text.
async function convertKmlBytesToText(bytes: ArrayBuffer): Promise<string> {
  const header: Uint8Array = new Uint8Array(bytes.slice(0, 2));
  if (header[0] === 0x50 && header[1] === 0x4b) {
    const zipArchive: JSZip = await JSZip.loadAsync(bytes);
    const kmlFileName: string | undefined = Object.keys(zipArchive.files).find((fileName: string) => fileName.toLowerCase().endsWith(".kml"));
    if (!kmlFileName) throw new Error("KMZ sin archivo .kml");
    return zipArchive.files[kmlFileName].async("string");
  }
  return new TextDecoder("utf-8").decode(bytes);
}

// Removes scripts and event handlers from the HTML descriptions that come from My Maps before they are shown in a popup.
export function sanitizeHtml(html: string): string {
  const template: HTMLTemplateElement = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("script,iframe,object,embed,style,link,meta,form").forEach((node: Element) => node.remove());
  template.content.querySelectorAll("*").forEach((node: Element) => {
    [...node.attributes].forEach((attribute: Attr) => {
      const attributeName: string = attribute.name.toLowerCase();
      const attributeValue: string = attribute.value.trim().toLowerCase();
      const isScriptLink: boolean = (attributeName === "href" || attributeName === "src") && attributeValue.startsWith("javascript:");
      if (attributeName.startsWith("on") || isScriptLink) node.removeAttribute(attribute.name);
    });
    if (node.tagName === "A") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });
  return template.innerHTML;
}

// Walks the KML document: folders become layer names, and every Placemark with a Point becomes a camera.
function parseKml(kmlText: string): CameraFeature[] {
  const xmlDocument: Document = new DOMParser().parseFromString(kmlText, "text/xml");
  if (xmlDocument.querySelector("parsererror")) throw new Error("KML inválido");
  const readChildText = (node: Element, tagName: string): string => {
    const child: Element | undefined = [...node.children].find((candidate: Element) => candidate.localName === tagName);
    return child ? child.textContent || "" : "";
  };
  const cameras: CameraFeature[] = [];

  const collectPlacemark = (placemark: Element, layerName: string): void => {
    const name: string = readChildText(placemark, "name") || "(sin nombre)";
    const description: string = readChildText(placemark, "description");
    const extraFields: Array<[string, string]> = [];
    placemark.querySelectorAll("ExtendedData Data").forEach((dataNode: Element) => {
      const value: string = dataNode.querySelector("value")?.textContent?.trim() || "";
      if (value) extraFields.push([dataNode.getAttribute("name") || "", value]);
    });
    placemark.querySelectorAll("Point").forEach((pointNode: Element) => {
      const [longitude, latitude] = readChildText(pointNode, "coordinates").trim().split(",").map(Number);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
      cameras.push({
        identifier: `${layerName}:${name}:${cameras.length}`,
        name,
        layerName,
        coordinates: [latitude, longitude],
        descriptionHtml: description ? sanitizeHtml(description) : "",
        extraFields,
      });
    });
  };

  const walk = (node: Element, layerName: string): void => {
    [...node.children].forEach((child: Element) => {
      if (child.localName === "Folder") walk(child, readChildText(child, "name") || "Capa");
      else if (child.localName === "Document") walk(child, layerName);
      else if (child.localName === "Placemark") collectPlacemark(child, layerName);
    });
  };
  walk(xmlDocument.documentElement, "Capa");
  return cameras;
}

// How long to wait before asking again for a list that did not arrive.
const RETRY_DELAY_MILLISECONDS: number = 2000;

async function fetchCameras(parameters: Record<string, string>): Promise<CameraFeature[]> {
  const startedAt: number = Date.now();
  const response: Response = await fetch(buildApiUrl("kml", parameters), { cache: "no-store" });
  if (!response.ok) throw new Error((await response.text()).slice(0, 160) || `HTTP ${response.status}`);
  const bytes: ArrayBuffer = await response.arrayBuffer();
  const kmlText: string = await convertKmlBytesToText(bytes);
  // Apps Script reports its failures as text, with a successful status.
  if (kmlText.startsWith("ERROR:")) throw new Error(kmlText.slice(6, 166).trim());
  const cameras: CameraFeature[] = parseKml(kmlText);
  // The size tells whether Google already sends the last change of the map.
  recordDiagnostic(`mapa de cámaras ${parameters.refresh ? "recién descargado" : "guardado en el servidor"}: ${cameras.length} cámaras, ${bytes.byteLength} bytes, ${Date.now() - startedAt} ms`);
  return cameras;
}

// Fetches and parses the camera layer (CCTV, Antel TV, Ministerio…). Called on every page open with refresh=1, so the
// backend downloads My Maps again instead of serving a cached copy: an edit in My Maps shows on reload. A failed
// download is tried once more. After that only a browser without a list of its own (`needsAnyCopy`) takes the
// backend's older copy; the others keep theirs and say so, because App shows the error in the sidebar.
export async function loadCameras(needsAnyCopy: boolean): Promise<CameraFeature[]> {
  try {
    return await fetchCameras({ refresh: "1" });
  } catch (error) {
    recordDiagnostic(`mapa de cámaras: ${error instanceof Error ? error.message : String(error)}`);
    await new Promise<void>((resolve) => window.setTimeout(resolve, RETRY_DELAY_MILLISECONDS));
    return fetchCameras({ refresh: "1" }).catch((secondError: unknown) => {
      if (needsAnyCopy) return fetchCameras({});
      throw secondError;
    });
  }
}
