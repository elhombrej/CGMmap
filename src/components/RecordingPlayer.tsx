// Plays a recorded video and shows on the map, with a green bus, where the bus was at that same moment. Moving the
// progress bar of the video moves the bus. Used for the recordings of an incident (src/components/IncidentRecordings.tsx)
// and for the recording of an open camera (src/components/BusCameraVideo.tsx).

import { useEffect, useRef, useState, type ReactElement, type Ref } from "react";
import type L from "leaflet";
import { PlaybackLayer } from "../busCameras/playbackLayer";
import type { TrackPoint } from "../busCameras/videoTrack";

interface RecordingPlayerProps {
  video: Blob;
  // Empty when nothing is known of where the bus was: only the video is shown.
  track: TrackPoint[];
  busLabel: string;
  map: L.Map | null;
  // Where it starts playing.
  startSeconds?: number;
  // Lets the caller read the picture on screen.
  videoReference?: Ref<HTMLVideoElement>;
}

export function RecordingPlayer({ video, track, busLabel, map, startSeconds = 0, videoReference }: RecordingPlayerProps): ReactElement {
  const [videoUrl, setVideoUrl] = useState<string>("");
  useEffect(() => {
    const url: string = URL.createObjectURL(video);
    setVideoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [video]);

  // The bus is moved with every frame of the screen, straight on the map, without rendering the page again. While the
  // video is paused its time only changes when the operator moves the bar.
  const elementReference = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (!map || !track.length) return;
    const layer: PlaybackLayer = new PlaybackLayer(map, track, busLabel, startSeconds * 1000);
    let shownSeconds: number = -1;
    let animationFrame: number = 0;
    const follow = (): void => {
      const seconds: number | undefined = elementReference.current?.readyState ? elementReference.current.currentTime : undefined;
      if (seconds !== undefined && seconds !== shownSeconds) {
        shownSeconds = seconds;
        layer.moveTo(seconds * 1000);
      }
      animationFrame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(animationFrame);
      layer.remove();
    };
  }, [map, track, busLabel, startSeconds]);

  const setElement = (element: HTMLVideoElement | null): void => {
    elementReference.current = element;
    if (typeof videoReference === "function") videoReference(element);
    else if (videoReference) (videoReference as { current: HTMLVideoElement | null }).current = element;
  };
  return (
    <video
      ref={setElement}
      className="recording-video"
      src={videoUrl || undefined}
      controls
      autoPlay
      muted
      playsInline
      onLoadedMetadata={(loadEvent) => { loadEvent.currentTarget.currentTime = startSeconds; }}
    />
  );
}
