// Points out one switch of the left panel for three seconds: the whole screen goes a little dark except its row, which
// shines. App.tsx shows it over "Buses OTTO" when the operator clears the reminder of "Recientes" to sign in to OTTO.
// It never takes the mouse, so the operator can already click the row (styles: .switch-spotlight in theme.css).

import { useEffect, useRef, useState, type ReactElement } from "react";
import { revealInContainer } from "../hooks/useRevealOnOpen";

interface SwitchSpotlightProps {
  // The rows to look for, by `data-switch-key` (src/components/Sidebar.tsx); the first one on the page is used.
  switchKeys: string[];
  // Called when the time is up, or at once when no row is there.
  onEnd: () => void;
}

const SPOTLIGHT_MILLISECONDS: number = 3000;
// After that it fades out; as long as the transition of .switch-spotlight in theme.css.
const FADE_MILLISECONDS: number = 600;
// The panel may be sliding in or unfolding: the row is looked for during this time, and brought into view again after it.
const SETTLE_MILLISECONDS: number = 500;
const MARGIN_PIXELS: number = 6;

function findRow(switchKeys: string[]): HTMLElement | null {
  for (const switchKey of switchKeys) {
    const row: HTMLElement | null = document.querySelector<HTMLElement>(`[data-switch-key="${switchKey}"]`);
    if (row) return row;
  }
  return null;
}

export function SwitchSpotlight({ switchKeys, onEnd }: SwitchSpotlightProps): ReactElement {
  const frameReference = useRef<HTMLDivElement>(null);
  const [isShown, setIsShown] = useState<boolean>(false);
  // Read when the time is up, so a new function from the parent does not start the three seconds again.
  const onEndReference = useRef<() => void>(onEnd);
  onEndReference.current = onEnd;
  const keysText: string = switchKeys.join(" ");

  useEffect(() => {
    const startTime: number = performance.now();
    let shownAt: number | null = null;
    let hasSettled: boolean = false;
    let animationFrame: number = 0;
    // The row is followed in every frame: the panel slides and scrolls while the light is on.
    const follow = (now: number): void => {
      const row: HTMLElement | null = findRow(keysText.split(" "));
      if (row && shownAt === null) {
        shownAt = now;
        revealInContainer(row);
        setIsShown(true);
      }
      if (row && !hasSettled && now - startTime > SETTLE_MILLISECONDS) {
        hasSettled = true;
        revealInContainer(row);
      }
      if (shownAt === null ? now - startTime > SETTLE_MILLISECONDS : !row || now - shownAt > SPOTLIGHT_MILLISECONDS + FADE_MILLISECONDS) {
        onEndReference.current();
        return;
      }
      if (shownAt !== null && now - shownAt > SPOTLIGHT_MILLISECONDS) setIsShown(false);
      if (row && frameReference.current) {
        const box: DOMRect = row.getBoundingClientRect();
        Object.assign(frameReference.current.style, {
          left: `${box.left - MARGIN_PIXELS}px`,
          top: `${box.top - MARGIN_PIXELS}px`,
          width: `${box.width + 2 * MARGIN_PIXELS}px`,
          height: `${box.height + 2 * MARGIN_PIXELS}px`,
        });
      }
      animationFrame = requestAnimationFrame(follow);
    };
    animationFrame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(animationFrame);
  }, [keysText]);

  return <div ref={frameReference} className={`switch-spotlight ${isShown ? "is-shown" : ""}`} aria-hidden="true" />;
}
