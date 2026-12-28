// Notices of the first video of an incident marked "No ubicable": whoever marked it thought it could not be seen, and
// then a bus recorded it. src/App.tsx passes the incidents and the recordings of this computer (made here or received
// from another one, src/busCameras/useIncidentRecordings.ts), announces the new notices, and hands the list to
// "Recientes" in src/components/AlertsDrawer.tsx.
//
// There is one per incident: the videos that follow bring no other. A video from before the mark brings none, because it
// was already there to be seen.

import { useEffect, useMemo } from "react";
import type { TrackedEvent } from "../../shared/types";
import { recentKeys } from "../hooks/useClearedRecents";
import { incidentIdentifiersOf } from "../waze/eventGroups";
import type { IncidentRecording } from "./incidentRecordingStore";

// Which ones were announced, so a reload does not announce them again. Kept longer than the videos.
const STORAGE_KEY: string = "cgm-video-notices-v1";
const KEEP_MILLISECONDS: number = 24 * 3600000;

export interface VideoNotice {
  // One per report of the incident (src/hooks/useClearedRecents.ts); the first names the notice.
  keys: string[];
  incident: TrackedEvent;
  recording: IncidentRecording;
  // When the video ended.
  createdAt: number;
}

interface VideoNoticesOptions {
  isOn: boolean;
  incidents: TrackedEvent[];
  // Newest first.
  recordingsOf: (incident: TrackedEvent) => IncidentRecording[];
  // Receives the notices that deserve a pop-up and a sound. Must be stable.
  onAnnounce: (notices: VideoNotice[]) => void;
}

// Announced key -> when.
function readAnnounced(): Record<string, number> {
  try {
    const stored: Record<string, number> = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, number>;
    return Object.fromEntries(Object.entries(stored).filter(([, announcedAt]) => Date.now() - announcedAt < KEEP_MILLISECONDS));
  } catch {
    return {};
  }
}

export function useVideoNotices({ isOn, incidents, recordingsOf, onAnnounce }: VideoNoticesOptions): VideoNotice[] {
  const notices: VideoNotice[] = useMemo(() => {
    if (!isOn) return [];
    const noticedRecordings: Set<string> = new Set();
    return incidents.flatMap((incident: TrackedEvent) => {
      if (incident.review?.status !== "not_found") return [];
      const first: IncidentRecording | undefined = recordingsOf(incident).at(-1);
      // Waze may have sent the same incident as two reports.
      if (!first || noticedRecordings.has(first.identifier)) return [];
      const createdAt: number = first.startedAt + first.durationMilliseconds;
      if (createdAt <= incident.review.reviewedAt) return [];
      noticedRecordings.add(first.identifier);
      return [{ keys: incidentIdentifiersOf(incident, incident.identifier).map(recentKeys.video), incident, recording: first, createdAt }];
    });
  }, [isOn, incidents, recordingsOf]);

  useEffect(() => {
    if (!notices.length) return;
    const announced: Record<string, number> = readAnnounced();
    const toAnnounce: VideoNotice[] = notices.filter((notice: VideoNotice) => !notice.keys.some((key: string) => key in announced));
    if (!toAnnounce.length) return;
    toAnnounce.flatMap((notice: VideoNotice) => notice.keys).forEach((key: string) => { announced[key] = Date.now(); });
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(announced));
    } catch {
      // Without storage they are announced again after a reload.
    }
    onAnnounce(toAnnounce);
  }, [notices, onAnnounce]);

  return notices;
}
