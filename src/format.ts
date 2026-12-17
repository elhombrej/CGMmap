// Small formatting helpers shared by the drawers, popups and toasts.

import type { TrackedEvent, WazeAlertFeature } from "../shared/types";

// "ahora", "hace 5 min", "hace 2 h", "hace 1 d".
export function formatTimeAgo(timestamp: number, now: number = Date.now()): string {
  const minutes: number = Math.max(0, Math.round((now - timestamp) / 60000));
  if (minutes < 1) return "ahora";
  if (minutes < 60) return `hace ${minutes} min`;
  if (minutes < 1440) return `hace ${Math.round(minutes / 60)} h`;
  return `hace ${Math.round(minutes / 1440)} d`;
}

// "14:05" in the browser's local time.
export function formatClockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("es-UY", { hour: "2-digit", minute: "2-digit" });
}

// Title of an event: its label plus the street (or description, or city) when known.
export function describeEvent(event: Pick<TrackedEvent | WazeAlertFeature, "label" | "street" | "description" | "city">): string {
  return [event.label, event.street || event.description || event.city].filter(Boolean).join(" · ");
}

// Copies text to the clipboard, falling back to the old textarea trick on plain-http pages.
export async function copyPlainText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textArea: HTMLTextAreaElement = document.createElement("textarea");
    textArea.value = text;
    textArea.style.position = "fixed";
    textArea.style.opacity = "0";
    document.body.appendChild(textArea);
    textArea.select();
    let isCopied: boolean = false;
    try {
      isCopied = document.execCommand("copy");
    } catch {
      isCopied = false;
    }
    textArea.remove();
    return isCopied;
  }
}

// The name to show for a person on the page ("Abierto por Joaquín", comments, reviews, who is online). Operators
// sign in with "Nombre" and "Apellido" (NameDialog.tsx), but the shared data only keeps them joined in one string,
// "Joaquín Padrón", so the first name has to be worked out from it. The full name stays in each spot's tooltip.
export function firstNameOf(fullName: string): string {
  // The first word. A two-word first name ("María José") shows only its first word; the tooltip has the rest.
  const firstWord: string = fullName.trim().split(/\s+/)[0];
  return firstWord || fullName;
}
