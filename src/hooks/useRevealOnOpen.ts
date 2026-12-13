// Every collapsible of the app (sidebar sections, switch options, "Publicar en X" lists, the unplaced
// traffic-light list…) calls this with its open state and puts the returned ref on the part that appears.
// When it opens, the nearest scrolling panel scrolls just enough to show it whole (or its top, when it is
// taller than the panel), so nothing opens below the visible area.
//
// The scrolling is done by hand on the closest scrollable ancestor, not with element.scrollIntoView, because
// inside a map popup scrollIntoView would also move Leaflet's own containers.

import { useEffect, useRef, type RefObject } from "react";

function scrollableAncestor(element: HTMLElement): HTMLElement | null {
  let candidate: HTMLElement | null = element.parentElement;
  while (candidate) {
    const overflowY: string = getComputedStyle(candidate).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && candidate.scrollHeight > candidate.clientHeight) return candidate;
    candidate = candidate.parentElement;
  }
  return null;
}

// Scrolls `container` the least needed to bring `element` into view.
export function revealInContainer(element: HTMLElement): void {
  const container: HTMLElement | null = scrollableAncestor(element);
  if (!container) return;
  const containerBox: DOMRect = container.getBoundingClientRect();
  const elementBox: DOMRect = element.getBoundingClientRect();
  const margin: number = 12;
  let change: number = 0;
  if (elementBox.bottom > containerBox.bottom - margin) change = elementBox.bottom - containerBox.bottom + margin;
  // A part taller than the panel shows from its top.
  if (elementBox.top - change < containerBox.top + margin) change = elementBox.top - containerBox.top - margin;
  if (change !== 0) container.scrollBy({ top: change, behavior: "smooth" });
}

export function useRevealOnOpen<ElementType extends HTMLElement>(isOpen: boolean): RefObject<ElementType> {
  const reference = useRef<ElementType>(null);
  // Only a change from closed to open scrolls: parts that are already open when the page loads stay put.
  const wasOpenReference = useRef<boolean>(isOpen);
  useEffect(() => {
    const wasOpen: boolean = wasOpenReference.current;
    wasOpenReference.current = isOpen;
    if (!isOpen || wasOpen) return;
    // After the browser has laid out the newly shown content.
    const frame: number = requestAnimationFrame(() => {
      if (reference.current) revealInContainer(reference.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);
  return reference as RefObject<ElementType>;
}
