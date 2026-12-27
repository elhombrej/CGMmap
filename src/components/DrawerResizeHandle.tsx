// The left edge of a right drawer, which can be dragged to change its width (or moved with the arrow keys). While
// dragging it only changes a CSS variable of the app shell, so the page is not rendered again on every movement; the
// final width goes to `onChangeWidth`. Used by src/components/BusCamerasDrawer.tsx; the CSS is in src/styles/theme.css.

import type { KeyboardEvent, PointerEvent, ReactElement } from "react";

const MINIMUM_WIDTH: number = 320;
// What always stays free for the map and the left panel (the same number limits the width in theme.css).
const MINIMUM_FREE_WIDTH: number = 380;
const KEYBOARD_STEP: number = 40;

interface DrawerResizeHandleProps {
  width: number;
  // The CSS variable of ".app-shell" that holds the width.
  widthVariable: string;
  onChangeWidth: (width: number) => void;
}

function limitWidth(width: number): number {
  return Math.round(Math.max(MINIMUM_WIDTH, Math.min(width, window.innerWidth - MINIMUM_FREE_WIDTH)));
}

export function DrawerResizeHandle({ width, widthVariable, onChangeWidth }: DrawerResizeHandleProps): ReactElement {
  const startDragging = (pointerDown: PointerEvent<HTMLDivElement>): void => {
    const handle: HTMLDivElement = pointerDown.currentTarget;
    const drawer: HTMLElement | null = handle.parentElement;
    const shell: HTMLElement | null = handle.closest<HTMLElement>(".app-shell");
    if (!shell || !drawer) return;
    pointerDown.preventDefault();
    handle.setPointerCapture(pointerDown.pointerId);
    const startX: number = pointerDown.clientX;
    const startWidth: number = drawer.offsetWidth;
    let nextWidth: number = startWidth;
    // Without this class the panels and the map would follow the pointer with their usual half-second transition.
    shell.classList.add("is-resizing");

    const drag = (pointerMove: globalThis.PointerEvent): void => {
      nextWidth = limitWidth(startWidth + startX - pointerMove.clientX);
      shell.style.setProperty(widthVariable, `${nextWidth}px`);
    };
    const finish = (): void => {
      handle.removeEventListener("pointermove", drag);
      handle.removeEventListener("lostpointercapture", finish);
      shell.classList.remove("is-resizing");
      onChangeWidth(nextWidth);
    };
    handle.addEventListener("pointermove", drag);
    // Fires on release, on cancel and if the drawer closes meanwhile.
    handle.addEventListener("lostpointercapture", finish);
  };

  const moveWithKeyboard = (keyDown: KeyboardEvent<HTMLDivElement>): void => {
    if (keyDown.key !== "ArrowLeft" && keyDown.key !== "ArrowRight") return;
    keyDown.preventDefault();
    onChangeWidth(limitWidth(width + (keyDown.key === "ArrowLeft" ? KEYBOARD_STEP : -KEYBOARD_STEP)));
  };

  return (
    <div
      className="drawer-resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="Cambiar el ancho del panel"
      aria-valuenow={width}
      aria-valuemin={MINIMUM_WIDTH}
      tabIndex={0}
      title="Arrastrá para cambiar el ancho"
      onPointerDown={startDragging}
      onKeyDown={moveWithKeyboard}
    />
  );
}
