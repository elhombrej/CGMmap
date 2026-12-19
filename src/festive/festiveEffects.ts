// Small, purely visual animations for "Modo navidad": a confetti and snow burst when the mode is switched on,
// and a few sparkles where the user clicks an event, a button or a map marker. Everything is drawn in a fixed
// overlay (class festive-layer in src/styles/navidad.css) that ignores the mouse, and the click listener only
// observes events, so no behaviour of the app changes. Nothing runs when the user prefers reduced motion.

const PASTEL_COLORS: readonly string[] = ["#f2b8c2", "#bfe0cf", "#d9ccf0", "#f9ddb8", "#e8c77a"];

// Clicking one of these shows sparkles (events in the drawers, markers on the map, buttons and the top bar).
const SPARKLE_TARGET_SELECTOR: string =
  ".event-row, .map-pin, .event-badge, .leaflet-marker-icon, .launch-tile, .button, .top-bar-button, .search-chip, .toast";

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Creates the overlay element and removes it after the animation is over.
function createLayer(lifetimeInMilliseconds: number): HTMLDivElement {
  const layer: HTMLDivElement = document.createElement("div");
  layer.className = "festive-layer";
  layer.setAttribute("aria-hidden", "true");
  document.body.appendChild(layer);
  window.setTimeout(() => layer.remove(), lifetimeInMilliseconds);
  return layer;
}

function randomBetween(minimum: number, maximum: number): number {
  return minimum + Math.random() * (maximum - minimum);
}

// Called once when the switch goes from off to on.
export function playFestiveBurst(): void {
  if (prefersReducedMotion()) return;
  const layer: HTMLDivElement = createLayer(4200);
  for (let index = 0; index < 36; index += 1) {
    const piece: HTMLSpanElement = document.createElement("span");
    const isSnow: boolean = index % 3 === 0;
    piece.className = isSnow ? "festive-snow" : "festive-confetti";
    piece.style.left = `${randomBetween(0, 100)}%`;
    piece.style.animationDuration = `${randomBetween(2.2, 3.8)}s`;
    piece.style.animationDelay = `${randomBetween(0, 0.5)}s`;
    piece.style.setProperty("--festive-drift", `${randomBetween(-60, 60)}px`);
    piece.style.setProperty("--festive-spin", `${randomBetween(180, 540)}deg`);
    if (!isSnow) piece.style.background = PASTEL_COLORS[index % PASTEL_COLORS.length];
    layer.appendChild(piece);
  }
}

// Draws a handful of tiny four-point stars flying out from the click position.
function playSparkles(pointerX: number, pointerY: number): void {
  const layer: HTMLDivElement = createLayer(800);
  for (let index = 0; index < 7; index += 1) {
    const angle: number = (index / 7) * Math.PI * 2 + Math.random() * 0.5;
    const distance: number = randomBetween(18, 34);
    const spark: HTMLSpanElement = document.createElement("span");
    spark.className = "festive-spark";
    spark.style.left = `${pointerX}px`;
    spark.style.top = `${pointerY}px`;
    spark.style.background = PASTEL_COLORS[index % PASTEL_COLORS.length];
    spark.style.clipPath = "polygon(50% 0, 62% 38%, 100% 50%, 62% 62%, 50% 100%, 38% 62%, 0 50%, 38% 38%)";
    spark.style.setProperty("--festive-dx", `${Math.cos(angle) * distance}px`);
    spark.style.setProperty("--festive-dy", `${Math.sin(angle) * distance}px`);
    layer.appendChild(spark);
  }
}

// Starts listening for clicks while the mode is on; returns the function that stops it.
export function startFestiveClickSparkles(): () => void {
  if (prefersReducedMotion()) return () => undefined;
  const handlePointerDown = (pointerEvent: PointerEvent): void => {
    const target: Element | null = pointerEvent.target instanceof Element ? pointerEvent.target : null;
    if (target && target.closest(SPARKLE_TARGET_SELECTOR)) playSparkles(pointerEvent.clientX, pointerEvent.clientY);
  };
  // Capture + passive: observes the click without interfering with any handler of the app.
  document.addEventListener("pointerdown", handlePointerDown, { capture: true, passive: true });
  return () => document.removeEventListener("pointerdown", handlePointerDown, { capture: true });
}
