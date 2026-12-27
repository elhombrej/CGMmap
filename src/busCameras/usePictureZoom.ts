// Zoom of a camera's picture: the wheel zooms where the mouse is, and dragging draws a rectangle that then fills the
// camera. The wheel also goes back. src/components/BusCameraVideo.tsx uses it, and src/busCameras/videoSnapshot.ts
// copies the part of the picture that `zoom` leaves in view.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";

const HIGHEST_SCALE: number = 8;
// Below this the picture goes back to its whole size, so the last turn of the wheel does not leave it almost whole.
const LOWEST_SCALE: number = 1.05;
const WHEEL_SPEED: number = 0.002;
const PIXELS_PER_WHEEL_LINE: number = 33;
// A smaller rectangle, as a part of the camera, is taken for a click.
const SMALLEST_SELECTION: number = 0.03;

// `left` and `top` are the corner in view, as parts of the picture's width and height.
export interface PictureZoom {
  scale: number;
  left: number;
  top: number;
}

// A corner of the rectangle, as parts of the camera's width and height.
interface ScreenPoint {
  x: number;
  y: number;
}

interface Selection {
  start: ScreenPoint;
  end: ScreenPoint;
}

export interface PictureZoomControls {
  zoom: PictureZoom;
  pictureStyle: CSSProperties;
  // The rectangle being drawn, or null.
  selectionStyle: CSSProperties | null;
  resetZoom: () => void;
  pointerHandlers: {
    onPointerDown: (pointerEvent: PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (pointerEvent: PointerEvent<HTMLDivElement>) => void;
    onPointerUp: () => void;
    onPointerCancel: () => void;
  };
}

const WHOLE_PICTURE: PictureZoom = { scale: 1, left: 0, top: 0 };

function limit(value: number, lowest: number, highest: number): number {
  return Math.min(highest, Math.max(lowest, value));
}

// Keeps the view inside the picture.
function buildZoom(scale: number, left: number, top: number): PictureZoom {
  if (scale < LOWEST_SCALE) return WHOLE_PICTURE;
  const highestCorner: number = 1 - 1 / scale;
  return { scale, left: limit(left, 0, highestCorner), top: limit(top, 0, highestCorner) };
}

function findScreenPoint(element: HTMLElement, clientX: number, clientY: number): ScreenPoint {
  const bounds: DOMRect = element.getBoundingClientRect();
  return { x: limit((clientX - bounds.left) / bounds.width, 0, 1), y: limit((clientY - bounds.top) / bounds.height, 0, 1) };
}

export function usePictureZoom(screenReference: RefObject<HTMLDivElement | null>): PictureZoomControls {
  const [zoom, setZoom] = useState<PictureZoom>(WHOLE_PICTURE);
  const [selection, setSelection] = useState<Selection | null>(null);
  const zoomReference = useRef<PictureZoom>(zoom);
  const applyZoom = useCallback((nextZoom: PictureZoom): void => {
    zoomReference.current = nextZoom;
    setZoom(nextZoom);
  }, []);

  // Not a React handler: those cannot stop the drawer from scrolling.
  useEffect(() => {
    const screenElement: HTMLDivElement | null = screenReference.current;
    if (!screenElement) return;
    const handleWheel = (wheelEvent: WheelEvent): void => {
      const { scale, left, top } = zoomReference.current;
      // With the whole picture in view there is nothing to go back to, so the drawer scrolls.
      if (scale === 1 && wheelEvent.deltaY >= 0) return;
      wheelEvent.preventDefault();
      const pixels: number = wheelEvent.deltaY * (wheelEvent.deltaMode === WheelEvent.DOM_DELTA_LINE ? PIXELS_PER_WHEEL_LINE : 1);
      const nextScale: number = limit(scale * Math.exp(-pixels * WHEEL_SPEED), 1, HIGHEST_SCALE);
      // The spot under the mouse stays under it.
      const mouse: ScreenPoint = findScreenPoint(screenElement, wheelEvent.clientX, wheelEvent.clientY);
      applyZoom(buildZoom(nextScale, left + mouse.x / scale - mouse.x / nextScale, top + mouse.y / scale - mouse.y / nextScale));
    };
    screenElement.addEventListener("wheel", handleWheel, { passive: false });
    return () => screenElement.removeEventListener("wheel", handleWheel);
  }, [screenReference, applyZoom]);

  const handlePointerDown = (pointerEvent: PointerEvent<HTMLDivElement>): void => {
    // A finger scrolls the drawer, and "Abrir video" is a button on the picture.
    if (pointerEvent.button !== 0 || pointerEvent.pointerType === "touch" || (pointerEvent.target as HTMLElement).closest("button")) return;
    pointerEvent.preventDefault();
    pointerEvent.currentTarget.setPointerCapture(pointerEvent.pointerId);
    const start: ScreenPoint = findScreenPoint(pointerEvent.currentTarget, pointerEvent.clientX, pointerEvent.clientY);
    setSelection({ start, end: start });
  };
  const handlePointerMove = (pointerEvent: PointerEvent<HTMLDivElement>): void => {
    if (selection) setSelection({ ...selection, end: findScreenPoint(pointerEvent.currentTarget, pointerEvent.clientX, pointerEvent.clientY) });
  };
  const area = selection && {
    left: Math.min(selection.start.x, selection.end.x),
    top: Math.min(selection.start.y, selection.end.y),
    width: Math.abs(selection.start.x - selection.end.x),
    height: Math.abs(selection.start.y - selection.end.y),
  };
  const handlePointerUp = (): void => {
    setSelection(null);
    const longestSide: number = area ? Math.max(area.width, area.height) : 0;
    if (!area || longestSide < SMALLEST_SELECTION) return;
    // The rectangle ends up in the middle, as large as it fits.
    const nextScale: number = limit(zoom.scale / longestSide, 1, HIGHEST_SCALE);
    const centerX: number = zoom.left + (area.left + area.width / 2) / zoom.scale;
    const centerY: number = zoom.top + (area.top + area.height / 2) / zoom.scale;
    applyZoom(buildZoom(nextScale, centerX - 0.5 / nextScale, centerY - 0.5 / nextScale));
  };

  return {
    zoom,
    pictureStyle: { transform: `scale(${zoom.scale}) translate(${-zoom.left * 100}%, ${-zoom.top * 100}%)` },
    selectionStyle: area && { left: `${area.left * 100}%`, top: `${area.top * 100}%`, width: `${area.width * 100}%`, height: `${area.height * 100}%` },
    resetZoom: useCallback(() => applyZoom(WHOLE_PICTURE), [applyZoom]),
    pointerHandlers: { onPointerDown: handlePointerDown, onPointerMove: handlePointerMove, onPointerUp: handlePointerUp, onPointerCancel: () => setSelection(null) },
  };
}
