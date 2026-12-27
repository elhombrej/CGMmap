// The green bus on the map that repeats what a bus did while its video was recorded, with the stretch it travelled as
// a green line. src/components/RecordingPlayer.tsx makes one for the video it plays and moves it with the video.

import L from "leaflet";
import type { LatitudeLongitude } from "../../shared/types";
import { findTrackSpot, type TrackPoint, type TrackSpot } from "./videoTrack";

const TRACK_LINE_STYLE: L.PolylineOptions = { color: "#16a34a", weight: 6, opacity: 0.75, lineCap: "round", interactive: false };
// Over every pin, so the incident does not cover it when it passes by.
const MARKER_Z_INDEX: number = 6000;
const MARKER_SIZE: number = 30;
const CLOSEST_ZOOM: number = 17;

// "19:32:10", in Montevideo time.
function formatSecond(time: number): string {
  return new Date(time).toLocaleTimeString("es-UY", { timeZone: "America/Montevideo", hour12: false });
}

export class PlaybackLayer {
  private readonly line: L.Polyline;
  private readonly marker: L.Marker;
  private wasInView: boolean = false;

  constructor(private readonly map: L.Map, private readonly track: TrackPoint[], busLabel: string, startPosition: number) {
    const spot: TrackSpot = findTrackSpot(track, startPosition);
    this.line = L.polyline(track.map((point: TrackPoint) => point.coordinates), TRACK_LINE_STYLE).addTo(map);
    const icon: L.DivIcon = L.divIcon({
      className: "",
      iconSize: [MARKER_SIZE, MARKER_SIZE],
      iconAnchor: [MARKER_SIZE / 2, MARKER_SIZE / 2],
      html:
        `<div class="bus-marker is-playback"><div class="bus-arrow"><svg viewBox="0 0 24 24"><path class="head" d="M12 2 L21 21 L12 16.5 L3 21 Z"/></svg></div>` +
        `<div class="playback-label"><strong></strong> <span></span></div></div>`,
    });
    this.marker = L.marker(spot.coordinates, { icon, interactive: false, zIndexOffset: MARKER_Z_INDEX }).addTo(map);
    this.marker.getElement()!.querySelector("strong")!.textContent = busLabel;
    this.frame(spot.coordinates);
    this.moveTo(startPosition);
  }

  // Puts the bus where it was at that moment of the video, in milliseconds from its start.
  moveTo(position: number): void {
    const { coordinates, heading, at }: TrackSpot = findTrackSpot(this.track, position);
    this.marker.setLatLng(coordinates);
    const element: HTMLElement | undefined = this.marker.getElement();
    if (element) {
      element.querySelector<HTMLElement>(".bus-arrow")!.style.transform = `rotate(${heading ?? 0}deg)`;
      element.querySelector(".playback-label span")!.textContent = formatSecond(at);
    }
    // The map follows the bus when it leaves the view, but not when it is the operator who moved the map away.
    const isInView: boolean = this.map.getBounds().contains(coordinates);
    if (!isInView && this.wasInView) this.map.panTo(coordinates);
    this.wasInView = isInView;
  }

  remove(): void {
    this.line.remove();
    this.marker.remove();
  }

  // A short track, as when a bus passes by an incident, is shown whole and from near, to compare it with the video. Of a
  // long one, where the bus starts.
  private frame(start: LatitudeLongitude): void {
    const bounds: L.LatLngBounds = this.line.getBounds();
    if (this.map.getBoundsZoom(bounds) >= CLOSEST_ZOOM - 2) this.map.fitBounds(bounds, { maxZoom: CLOSEST_ZOOM });
    else if (!this.map.getBounds().contains(start)) this.map.panTo(start);
  }
}
